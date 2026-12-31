import { createClient } from "@libsql/client"
import { sql, type SQL } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { chatgptHostId } from "../src/internal/chatgpt-host.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { connect, createTestRuntime, mailConnection } from "./helpers.ts"
import { activityEvent, pendingApproval } from "./support/store.ts"

import type { EnvDatabase } from "@vite-hub/env/database"
import type { ConnectionStore } from "../src/store.ts"

const encryptionKeys = [new Uint8Array(32).fill(5)]
const dialect = new SQLiteDialect()

afterEach(() => {
  vi.restoreAllMocks()
})

function openMeteredSqlite(rttMs = 0) {
  const client = createClient({ url: ":memory:" })
  const rawDb = drizzle({ client })
  let rtts = 0
  let statements = 0
  const trips: string[] = []
  const rawTargets = new WeakMap<object, unknown>()

  function wrapLazy<T extends PromiseLike<unknown>>(query: T, label: string): T {
    const proxy = new Proxy(query as object, {
      get(target, prop, receiver) {
        if (prop === "then") {
          return (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
            rtts++
            statements++
            trips.push(label)
            const delayed = rttMs > 0 ? new Promise(resolve => setTimeout(resolve, rttMs)).then(() => target) : Promise.resolve(target)
            return delayed.then(onFulfilled, onRejected)
          }
        }
        const value: unknown = Reflect.get(target, prop, receiver)
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as T
    rawTargets.set(proxy as object, query)
    return proxy
  }

  const rawBatch = (rawDb as unknown as { batch: (items: unknown[]) => Promise<unknown[]> }).batch.bind(rawDb)

  const db = {
    all(query: SQL) {
      return wrapLazy(rawDb.all(query), `all:${dialect.sqlToQuery(query).sql.split(" ").slice(0, 2).join(" ")}`)
    },
    run(query: SQL) {
      return wrapLazy(rawDb.run(query), `run:${dialect.sqlToQuery(query).sql.split(" ").slice(0, 2).join(" ")}`)
    },
    async batch(items: unknown[]) {
      rtts++
      statements += items.length
      trips.push(`batch:${items.length}`)
      if (rttMs > 0) await new Promise(resolve => setTimeout(resolve, rttMs))
      const unwrapped = items.map(item => (item && typeof item === "object" ? (rawTargets.get(item) ?? item) : item))
      return await rawBatch(unwrapped)
    },
  }

  return {
    client,
    db: db as unknown as EnvDatabase,
    rawDb,
    reset() {
      rtts = 0
      statements = 0
      trips.length = 0
    },
    stats() {
      return { rtts, statements, trips: [...trips] }
    },
  }
}

describe("Connections D1 batching, indexes, backoff, and bad-condition invariants", () => {
  it("folds warm provider calls into 2 D1 RTTs (1 pre-HTTP batch + 1 post-HTTP), including when activity pruning is due", async () => {
    const metered = openMeteredSqlite()
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5)
    try {
      const store = createDatabaseConnectionStore({ db: metered.db, encryptionKeys })
      const test = createTestRuntime(mailConnection(), store)
      await connect(test)
      const client = test.runtime.client("mail", {})

      await client.fetch("https://mail.example.com/mail/v1/users/me/labels")

      const decryptSpy = vi.spyOn(crypto.subtle, "decrypt")
      metered.reset()
      const response = await client.fetch("https://mail.example.com/mail/v1/users/me/labels")
      expect(response.status).toBe(200)
      expect(metered.stats().rtts).toBe(2)
      expect(metered.stats().trips).toEqual(["batch:2", "run:INSERT INTO"])
      expect(decryptSpy).not.toHaveBeenCalled()
      decryptSpy.mockRestore()

      const meteredPrune = openMeteredSqlite()
      try {
        const pruneStore = createDatabaseConnectionStore({
          activityRetention: { maxAge: "14d", maxRecords: 1 },
          db: meteredPrune.db,
          encryptionKeys,
        })
        const pruneTest = createTestRuntime(mailConnection(), pruneStore)
        await connect(pruneTest)
        const pruneClient = pruneTest.runtime.client("mail", {})
        await pruneClient.fetch("https://mail.example.com/mail/v1/users/me/labels")

        meteredPrune.reset()
        const pruneResp = await pruneClient.fetch("https://mail.example.com/mail/v1/users/me/labels")
        expect(pruneResp.status).toBe(200)
        expect(meteredPrune.stats().rtts).toBe(2)
        expect(meteredPrune.stats().trips).toEqual(["batch:2", "batch:2"])
        const rows = await meteredPrune.rawDb.all<{ id: string }>(sql`SELECT id FROM vitehub_env_activity WHERE namespace = 'connections'`)
        expect(rows).toHaveLength(1)
      }
      finally {
        meteredPrune.client.close()
      }
    }
    finally {
      metered.client.close()
      random.mockRestore()
    }
  })

  it("keeps batched started-audit + secret read for wrapped access.append in revoke() and bridge.use()", async () => {
    const metered = openMeteredSqlite()
    try {
      const store = createDatabaseConnectionStore({ db: metered.db, encryptionKeys })
      const test = createTestRuntime(mailConnection(), store)
      await connect(test)
      const client = test.runtime.client("mail", {})
      await client.fetch("https://mail.example.com/mail/v1/users/me/labels")

      const { connectionEnvAccess } = await import("@vite-hub/env/internal/connections")
      const context = connectionEnvAccess(store.bridge, {
        actor: { id: "agent", kind: "agent" },
        name: "mail",
        permission: "use",
      })
      metered.reset()
      const used = await store.bridge.use(context, "connection/mail", "direct-op", secret => secret.unseal())
      expect(used).toContain("access-token-secret-1")
      expect(metered.stats().rtts).toBe(2)
      expect(metered.stats().trips[0]).toBe("batch:2")
    }
    finally {
      metered.client.close()
    }
  })

  it("inserts 0 started rows for disconnected, reauth_required, and revoked connections", async () => {
    const metered = openMeteredSqlite()
    try {
      const store = createDatabaseConnectionStore({ db: metered.db, encryptionKeys })
      const test = createTestRuntime(mailConnection(), store)
      const client = test.runtime.client("mail", {})

      await store.state.get("mail")
      metered.reset()
      await expect(client.fetch("https://mail.example.com/mail/v1/users/me/labels")).rejects.toMatchObject({
        code: "CONNECTIONS_NOT_CONNECTED",
      })
      expect(metered.stats().rtts).toBe(1)
      expect(await metered.rawDb.all(sql`SELECT id FROM vitehub_env_activity`)).toEqual([])

      await connect(test)
      await metered.rawDb.run(sql`DELETE FROM vitehub_env_activity`)
      const currentState = (await store.state.get("mail"))!

      await store.state.put({ ...currentState, status: "reauth_required" })
      metered.reset()
      await expect(client.fetch("https://mail.example.com/mail/v1/users/me/labels")).rejects.toMatchObject({
        code: "CONNECTIONS_NEEDS_RECONNECT",
      })
      expect(metered.stats().rtts).toBe(1)
      expect(await metered.rawDb.all(sql`SELECT id FROM vitehub_env_activity`)).toEqual([])

      await store.state.put({ ...currentState, status: "revoked" })
      metered.reset()
      await expect(client.fetch("https://mail.example.com/mail/v1/users/me/labels")).rejects.toMatchObject({
        code: "CONNECTIONS_NOT_CONNECTED",
      })
      expect(metered.stats().rtts).toBe(1)
      expect(await metered.rawDb.all(sql`SELECT id FROM vitehub_env_activity`)).toEqual([])
    }
    finally {
      metered.client.close()
    }
  })

  it.each(["middle", "end"])("rejects tampering at the %s of a warm secret payload and records started + failed audit", async (position) => {
    const metered = openMeteredSqlite()
    try {
      const store = createDatabaseConnectionStore({ db: metered.db, encryptionKeys })
      const test = createTestRuntime(mailConnection(), store)
      await connect(test)
      const client = test.runtime.client("mail", {})

      await client.fetch("https://mail.example.com/mail/v1/users/me/labels")
      await metered.rawDb.run(sql`DELETE FROM vitehub_env_activity`)

      const [{ payload }] = (await metered.rawDb.all<{ payload: string }>(
        sql`SELECT payload FROM vitehub_env_secrets WHERE namespace = 'connections' AND key = 'connection/mail'`,
      ))
      const index = position === "middle" ? Math.floor(payload.length / 2) : payload.length - 1
      const flipped = `${payload.slice(0, index)}${payload[index] === "0" ? "1" : "0"}${payload.slice(index + 1)}`
      await metered.rawDb.run(
        sql`UPDATE vitehub_env_secrets SET payload = ${flipped} WHERE namespace = 'connections' AND key = 'connection/mail'`,
      )

      await expect(client.fetch("https://mail.example.com/mail/v1/users/me/labels")).rejects.toMatchObject({
        code: "ENV_BRIDGE_OPERATION_FAILED",
      })
      const events = await store.access.activity({ key: "connection/mail", limit: 10 })
      expect(events.map(e => e.outcome)).toEqual(["failed", "started"])
    }
    finally {
      metered.client.close()
    }
  })

  it("falls back to INSERT-only and warns when batched [INSERT, DELETE] prune fails", async () => {
    const metered = openMeteredSqlite()
    try {
      const baseDb = metered.db as unknown as {
        all: (q: SQL) => unknown
        run: (q: SQL) => unknown
        batch: (items: unknown[]) => Promise<unknown[]>
      }
      let failNextPruneBatch = false
      const failingBatchDb = {
        all: (q: SQL) => baseDb.all(q),
        run: (q: SQL) => baseDb.run(q),
        async batch(items: unknown[]) {
          if (failNextPruneBatch && items.length === 2) {
            failNextPruneBatch = false
            throw new Error("prune batch failed")
          }
          return await baseDb.batch(items)
        },
      }
      const store = createDatabaseConnectionStore({
        activityRetention: { maxAge: "14d", maxRecords: 1 },
        db: failingBatchDb as unknown as EnvDatabase,
        encryptionKeys,
      })
      await store.state.get("mail")
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
      failNextPruneBatch = true
      const event = activityEvent({ id: "kept-after-batch-fail" })
      await expect(store.access.append(event)).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not prune old activity"), expect.objectContaining({ message: "prune batch failed" }))
      const rows = await metered.rawDb.all<{ id: string }>(sql`SELECT id FROM vitehub_env_activity WHERE id = 'kept-after-batch-fail'`)
      expect(rows).toEqual([{ id: "kept-after-batch-fail" }])
    }
    finally {
      metered.client.close()
    }
  })

  it("falls back cleanly for custom ConnectionStore wrappers", async () => {
    const metered = openMeteredSqlite()
    try {
      const inner = createDatabaseConnectionStore({ db: metered.db, encryptionKeys })
      let stateGets = 0
      const customStore: ConnectionStore = {
        ...inner,
        state: {
          ...inner.state,
          async get(name) {
            stateGets++
            return await inner.state.get(name)
          },
        },
      }
      const test = createTestRuntime(mailConnection(), customStore)
      await connect(test)
      stateGets = 0
      const response = await test.runtime.client("mail", {}).fetch("https://mail.example.com/mail/v1/users/me/labels")
      expect(response.status).toBe(200)
      expect(stateGets).toBe(1)
    }
    finally {
      metered.client.close()
    }
  })

  it("creates approvals without AUTOINCREMENT, uses additive indexes, and batches >90 chunks in 1 RTT", async () => {
    const metered = openMeteredSqlite()
    try {
      const store = createDatabaseConnectionStore({ db: metered.db, encryptionKeys })
      await store.approvals.create(pendingApproval({ id: "a1", name: "conn_0" }))

      const seqTables = await metered.rawDb.all(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`)
      expect(seqTables).toEqual([])
      const [{ sql: ddl }] = await metered.rawDb.all<{ sql: string }>(sql`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'vitehub_connection_approvals'`)
      expect(ddl).not.toMatch(/AUTOINCREMENT/i)

      const names = Array.from({ length: 120 }, (_, i) => `conn_${i}`)
      await store.state.put({ name: "conn_0", scopes: [], status: "connected", updatedAt: "2026-12-01T00:00:00.000Z" })
      await store.state.put({ name: "conn_119", scopes: [], status: "connected", updatedAt: "2026-12-01T00:00:00.000Z" })

      metered.reset()
      const states = await store.state.getMany!(names)
      expect(Object.keys(states).sort()).toEqual(["conn_0", "conn_119"])
      expect(metered.stats().rtts).toBe(1)

      metered.reset()
      const counts = await store.approvals.pendingCounts(names)
      expect(counts).toEqual({ conn_0: 1 })
      expect(metered.stats().rtts).toBe(1)

      const explain = async (query: string) =>
        (await metered.client.execute(`EXPLAIN QUERY PLAN ${query}`)).rows.map(row => String(row.detail))

      expect(await explain(`SELECT name, COUNT(*) AS count FROM vitehub_connection_approvals WHERE status = 'pending' AND name IN ('conn_0', 'conn_1') GROUP BY name`))
        .toSatisfy((details: string[]) => details.some(d => d.includes("vitehub_connection_approvals_status_name")))
      expect(await explain(`SELECT id FROM vitehub_connection_approvals WHERE name = 'conn_0' ORDER BY sequence DESC LIMIT 101`))
        .toSatisfy((details: string[]) => details.some(d => d.includes("vitehub_connection_approvals_name")))
      expect(await explain(`SELECT state FROM vitehub_connection_authorizations WHERE name = 'conn_0' AND actor = 'user:1' AND redirect_uri = 'https://app.example/cb' AND expires_at > 100 AND url IS NOT NULL AND state LIKE 'console\\_%' ESCAPE '\\' ORDER BY expires_at DESC LIMIT 1`))
        .toSatisfy((details: string[]) => details.some(d => d.includes("vitehub_connection_authorizations_pending")))
      expect(await explain(`DELETE FROM vitehub_connection_authorizations WHERE expires_at <= 100`))
        .toSatisfy((details: string[]) => details.some(d => d.includes("vitehub_connection_authorizations_expires_at")))
    }
    finally {
      metered.client.close()
    }
  })

  it("shares concurrent chatgptHostId reads per store and retries after transient errors", async () => {
    const metered = openMeteredSqlite()
    try {
      const store = createDatabaseConnectionStore({ db: metered.db, encryptionKeys })
      let failOnce = true
      const flakySecrets = {
        ...store.secrets,
        async read(key: string) {
          if (failOnce) {
            failOnce = false
            throw new Error("transient failure")
          }
          return await store.secrets.read(key)
        },
      }
      await expect(chatgptHostId(flakySecrets)).rejects.toThrow("transient failure")
      const first = await chatgptHostId(flakySecrets)
      const readSpy = vi.spyOn(flakySecrets, "read")
      expect(await Promise.all([chatgptHostId(flakySecrets), chatgptHostId(flakySecrets)])).toEqual([first, first])
      expect(readSpy).toHaveBeenCalledTimes(1)
    }
    finally {
      metered.client.close()
    }
  })

  it("folds refreshLeases.claim() into 1 D1 RTT on acquire, busy, and expired, and backs off under contention", async () => {
    const metered = openMeteredSqlite()
    try {
      const store = createDatabaseConnectionStore({ activityRetention: false, db: metered.db, encryptionKeys })
      await store.state.get("mail")

      metered.reset()
      expect(await store.refreshLeases.claim({ expiresAt: 1000, name: "mail", now: 100, owner: "a", revision: "r1" })).toBe("acquired")
      expect(metered.stats().rtts).toBe(1)

      metered.reset()
      expect(await store.refreshLeases.claim({ expiresAt: 1000, name: "mail", now: 200, owner: "b", revision: "r1" })).toBe("busy")
      expect(metered.stats().rtts).toBe(1)

      metered.reset()
      expect(await store.refreshLeases.claim({ expiresAt: 2000, name: "mail", now: 1500, owner: "b", revision: "r1" })).toBe("expired")
      expect(metered.stats().rtts).toBe(1)
    }
    finally {
      metered.client.close()
    }

    const contended = openMeteredSqlite(5)
    try {
      let refreshCount = 0
      let valid = "initial-access"
      const providerFetch: typeof fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : input.toString()
        if (url === "https://auth.example.com/token") {
          if (String(init?.body).includes("grant_type=refresh_token")) {
            refreshCount++
            await new Promise(resolve => setTimeout(resolve, 250))
            valid = "rotated-access"
            return Response.json({ access_token: "rotated-access", expires_in: 3600, refresh_token: "rotated-refresh", token_type: "Bearer" })
          }
          return Response.json({ access_token: "initial-access", expires_in: 1, id_token: "acct-1", refresh_token: "ref-1", scope: "openid mail.modify", token_type: "Bearer" })
        }
        if (new Headers(init?.headers).get("authorization") !== `Bearer ${valid}`) {
          return Response.json({ error: { message: "unauthorized" } }, { status: 401 })
        }
        return Response.json({ labels: [{ id: "INBOX" }] })
      }
      let clock = Date.parse("2026-10-01T00:00:00.000Z")
      const makeRuntime = () => createConnectionsRuntime({
        definitions: { mail: mailConnection() },
        fetch: providerFetch,
        now: () => clock,
        store: createDatabaseConnectionStore({ activityRetention: false, db: contended.db, encryptionKeys }),
      })
      const setup = makeRuntime()
      const { state } = await setup.authorize({ actor: "user:owner", name: "mail", redirectUri: "http://127.0.0.1:8976/callback" })
      await setup.complete({ actor: "user:owner", code: "c1", state })

      const isolates = Array.from({ length: 5 }, () => makeRuntime())
      await Promise.all(isolates.map(r => r.status("mail")))

      clock += 500
      contended.reset()
      const results = await Promise.all(isolates.map(r => r.client("mail", {}).call("mail.labels.list", { userId: "me" })))
      expect(results).toHaveLength(5)
      expect(refreshCount).toBe(1)
      expect(contended.stats().rtts).toBeLessThan(65)
    }
    finally {
      contended.client.close()
    }
  })

  it("reconciles OAuth refs in constant DB round trips instead of scanning connections one by one", async () => {
    const metered = openMeteredSqlite()
    try {
      const store = createDatabaseConnectionStore({ db: metered.db, encryptionKeys, owner: "owner-1" })
      const removal = store.removal!
      const count = 20
      for (let i = 0; i < count; i++) {
        const name = `svc-${i}`
        const clientKey = `connections-client/shared-${i % 4}`
        await store.secrets.replace({
          expectedRevision: null,
          key: `connection/${name}`,
          value: JSON.stringify({ accessToken: `tok-${i}`, client: { id: `cid-${i}`, key: clientKey } }),
        })
        await removal.retain(name, clientKey)
        await removal.retain(name, `connections-server/host-${i % 3}`)
      }
      await removal.retain("ghost", "connections-client/shared-0")

      metered.reset()
      const result = await removal.reconcile("svc-0", Date.now(), async name => `connections-server/host-${Number(name.slice(4)) % 3}`)
      expect(result).toEqual({ preserveDiscovery: false })
      // Constant per-reconcile trips: refs + pending + batched tokens + batched retainMany + 1 stale ref delete (was 3*N+4 = 64).
      expect(metered.stats().rtts).toBeLessThanOrEqual(6)

      const remainingRefs = await metered.client.execute({
        args: ["connections:owner-1"],
        sql: "SELECT name, key FROM vitehub_connection_oauth_refs WHERE namespace = ? ORDER BY name, key",
      })
      expect(remainingRefs.rows.some(r => r.name === "ghost")).toBe(false)
      expect(remainingRefs.rows.filter(r => r.name === "svc-1")).toHaveLength(2)

      // Unreadable non-target secret preserves discovery without failing reconciliation.
      await metered.client.execute({
        args: ["connections:owner-1", "connection/svc-5"],
        sql: "UPDATE vitehub_env_secrets SET payload = 'not-a-valid-sealed-payload' WHERE namespace = ? AND key = ?",
      })
      const freshStore = createDatabaseConnectionStore({ db: metered.db, encryptionKeys, owner: "owner-1" })
      const degraded = await freshStore.removal!.reconcile("svc-0", Date.now(), async name => `connections-server/host-${Number(name.slice(4)) % 3}`)
      expect(degraded).toEqual({ preserveDiscovery: true })
    }
    finally {
      metered.client.close()
    }
  })
})
