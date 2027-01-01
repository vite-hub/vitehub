import { createRequire } from "node:module"

import { createClient } from "@libsql/client"
import type { SQL } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { PgDialect } from "drizzle-orm/pg-core"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { connect, createTestRuntime, mailConnection } from "./helpers.ts"
import { createTestHandler, postAction } from "./support/http.ts"
import { pendingApproval } from "./support/store.ts"

import type { EnvDatabase, EnvPostgresDatabase } from "@vite-hub/env/database"

interface PgliteClient {
  close(): Promise<void>
  exec(sql: string): Promise<unknown>
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>
}

const requireFromDatabase = createRequire(new URL("../../database/package.json", import.meta.url))
const { PGlite } = requireFromDatabase("@electric-sql/pglite") as { PGlite: new () => PgliteClient }

const sqliteDialect = new SQLiteDialect()
const pgDialect = new PgDialect()
const keyA = new Uint8Array(32).fill(11)
const keyB = new Uint8Array(32).fill(12)

afterEach(() => {
  vi.restoreAllMocks()
})

function openMeteredSqlite() {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  const rawDb = drizzle({ client })
  let rtts = 0
  const queries: Array<{ params: unknown[], sql: string }> = []
  const rawTargets = new WeakMap<object, unknown>()
  const stmtSql = new WeakMap<object, { params: unknown[], sql: string }>()

  function wrapLazy<T extends PromiseLike<unknown>>(query: T, built: { params: unknown[], sql: string }): T {
    const proxy = new Proxy(query as object, {
      get(target, prop, receiver) {
        if (prop === "then") {
          return (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
            rtts++
            queries.push(built)
            return Promise.resolve(target).then(onFulfilled, onRejected)
          }
        }
        const value: unknown = Reflect.get(target, prop, receiver)
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as T
    rawTargets.set(proxy as object, query)
    stmtSql.set(proxy as object, built)
    return proxy
  }

  const rawBatch = (rawDb as unknown as { batch: (items: unknown[]) => Promise<unknown[]> }).batch.bind(rawDb)
  const db = {
    all(query: SQL) {
      return wrapLazy(rawDb.all(query), sqliteDialect.sqlToQuery(query))
    },
    run(query: SQL) {
      return wrapLazy(rawDb.run(query), sqliteDialect.sqlToQuery(query))
    },
    async batch(items: unknown[]) {
      rtts++
      for (const item of items) {
        if (item && typeof item === "object") {
          const built = stmtSql.get(item)
          if (built) queries.push(built)
        }
      }
      return await rawBatch(items.map(item => (item && typeof item === "object" ? (rawTargets.get(item) ?? item) : item)))
    },
  }

  return {
    client,
    db: db as unknown as EnvDatabase,
    rawDb,
    reset() {
      rtts = 0
      queries.length = 0
    },
    stats() {
      return { queries: [...queries], rtts }
    },
  }
}

function openMeteredPglite() {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  let rtts = 0
  const queries: Array<{ params: unknown[], sql: string }> = []
  const db: EnvPostgresDatabase = {
    async execute(query) {
      rtts++
      const built = pgDialect.sqlToQuery(query)
      queries.push(built)
      return await pg.query(built.sql, built.params)
    },
  }
  return {
    db,
    pg,
    reset() {
      rtts = 0
      queries.length = 0
    },
    stats() {
      return { queries: [...queries], rtts }
    },
  }
}

describe("approval partial indexes, batched pruning, rotation, forgetAll, summaries, and Postgres connectedUse", { timeout: 60_000 }, () => {
  it("uses partial approval indexes on SQLite and PGlite with <=63-byte Postgres index names and batches legacy pruning", async () => {
    const baseMs = Date.parse("2026-10-01T00:00:00.000Z")
    const baseIso = new Date(baseMs).toISOString()

    const sq = openMeteredSqlite()
    const sqStore = createDatabaseConnectionStore({ activityRetention: { maxAge: "14d", maxRecords: 50 }, db: sq.db, encryptionKeys: [keyA], owner: "o1" })
    await sqStore.approvals.create(pendingApproval({ createdAt: new Date(baseMs), id: "seed-0" }))
    const sqIndexes = (await sq.client.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'vitehub_owned_connection_approvals'")).rows.map(r => String(r.name))
    for (const suffix of ["approvals_pending_expires", "approvals_finished_created", "approvals_finished_sequence", "approvals_legacy_fetch", "approvals_pending_actor"]) {
      const expected = `vitehub_owned_connection_${suffix}`
      expect(sqIndexes).toContain(expected)
      expect(expected.length).toBeLessThanOrEqual(63)
    }

    await sq.client.execute({
      args: ["o1", baseIso],
      sql: `WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 200)
            INSERT INTO vitehub_owned_connection_approvals (owner_id, id, name, actor, action, input, status, created_at)
            SELECT ?, 'fin-' || i, 'mail', 'agent:test', 'mail.messages.modify', '{}',
                   CASE i % 3 WHEN 0 THEN 'executed' WHEN 1 THEN 'failed' ELSE 'denied' END, ?
            FROM c`,
    })
    await sq.client.execute("ANALYZE")

    for (let i = 0; i < 20; i++) {
      await sqStore.approvals.create(pendingApproval({
        action: "fetch",
        createdAt: new Date(baseMs),
        id: `legacy-del-${i}`,
        input: { kind: "fetch", method: "POST", url: "https://mail.example.com/mcp" },
      }))
      await sqStore.approvals.create(pendingApproval({
        action: "fetch",
        createdAt: new Date(baseMs),
        id: `legacy-keep-${i}`,
        input: { kind: "fetch", method: "POST", url: "https://mail.example.com/other" },
      }))
    }
    sq.reset()
    await sqStore.approvals.recover(new Date(baseMs + 15 * 60_000).toISOString(), async approval => approval.id.startsWith("legacy-del-"))
    expect(sq.stats().rtts).toBeLessThanOrEqual(4)
    expect(await sqStore.approvals.get("legacy-del-0")).toBeUndefined()
    expect(await sqStore.approvals.get("legacy-keep-0")).toBeDefined()
    const remainingFinished = await sq.client.execute("SELECT COUNT(*) AS c FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND status IN ('executed', 'failed', 'denied')")
    expect(Number(remainingFinished.rows[0]!.c)).toBe(50)

    const explainSq = async (query: string) => (await sq.client.execute(`EXPLAIN QUERY PLAN ${query}`)).rows.map(r => String(r.detail))
    expect(await explainSq(`DELETE FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND status = 'pending' AND execution_expires_at IS NOT NULL AND execution_expires_at <= '${baseIso}'`))
      .toSatisfy((d: string[]) => d.some(line => line.includes("approvals_pending_expires")) && !d.some(line => line.startsWith("SCAN ")))
    expect(await explainSq(`DELETE FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND status IN ('executed', 'failed', 'denied') AND created_at <= '${baseIso}'`))
      .toSatisfy((d: string[]) => d.some(line => line.includes("approvals_finished_created")) && !d.some(line => line.startsWith("SCAN ")))
    expect(await explainSq(`SELECT sequence FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND status IN ('executed', 'failed', 'denied') ORDER BY sequence DESC LIMIT 1 OFFSET 49`))
      .toSatisfy((d: string[]) => d.some(line => line.includes("approvals_finished_sequence")) && !d.some(line => line.startsWith("SCAN ")))
    expect(await explainSq(`SELECT id FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND status = 'pending' AND action = 'fetch' AND execution_expires_at IS NULL AND created_at <= '${baseIso}' ORDER BY created_at, id LIMIT 100`))
      .toSatisfy((d: string[]) => d.some(line => line.includes("approvals_legacy_fetch")) && !d.some(line => line.startsWith("SCAN ")))
    expect(await explainSq(`SELECT COUNT(*) FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND status = 'pending' AND name = 'mail' AND actor = 'agent:test'`))
      .toSatisfy((d: string[]) => d.some(line => line.includes("approvals_pending_actor")) && !d.some(line => line.startsWith("SCAN ")))

    const pg = openMeteredPglite()
    const pgStore = createDatabaseConnectionStore({ activityRetention: { maxAge: "14d", maxRecords: 50 }, db: pg.db, encryptionKeys: [keyA], owner: "o1" })
    await pgStore.approvals.create(pendingApproval({ createdAt: new Date(baseMs), id: "seed-0" }))
    await pg.pg.query(
      `INSERT INTO vitehub_owned_connection_approvals (owner_id, id, name, actor, action, input, status, created_at)
       SELECT CASE WHEN g <= 1000 THEN 'o1' ELSE 'o2' END, 'fin-' || g, 'mail', 'agent:test', 'mail.messages.modify', '{}',
              CASE g % 3 WHEN 0 THEN 'executed' WHEN 1 THEN 'failed' ELSE 'denied' END, $1
       FROM generate_series(1, 2000) g`,
      [baseIso],
    )
    await pg.pg.exec("VACUUM ANALYZE vitehub_owned_connection_approvals")

    const explainPg = async (query: string, params: unknown[]) =>
      (await pg.pg.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${query}`, params)).rows.map(r => r["QUERY PLAN"]).join("\n")
    expect(await explainPg(`DELETE FROM vitehub_owned_connection_approvals WHERE owner_id = $1 AND status = 'pending' AND execution_expires_at IS NOT NULL AND execution_expires_at <= $2`, ["o1", baseIso]))
      .toContain("vitehub_owned_connection_approvals_pending_expires")
    expect(await explainPg(`DELETE FROM vitehub_owned_connection_approvals WHERE owner_id = $1 AND status IN ('executed', 'failed', 'denied') AND created_at <= $2`, ["o1", "2026-09-01T00:00:00.000Z"]))
      .toContain("vitehub_owned_connection_approvals_finished_created")
    expect(await explainPg(`SELECT sequence FROM vitehub_owned_connection_approvals WHERE owner_id = $1 AND status IN ('executed', 'failed', 'denied') ORDER BY sequence DESC LIMIT 1 OFFSET $2`, ["o1", 49]))
      .toContain("vitehub_owned_connection_approvals_finished_sequence")
    expect(await explainPg(`SELECT id FROM vitehub_owned_connection_approvals WHERE owner_id = $1 AND status = 'pending' AND action = 'fetch' AND execution_expires_at IS NULL AND created_at <= $2 ORDER BY created_at, id LIMIT 100`, ["o1", baseIso]))
      .toContain("vitehub_owned_connection_approvals_legacy_fetch")
    expect(await explainPg(`SELECT COUNT(*) FROM vitehub_owned_connection_approvals WHERE owner_id = $1 AND status = 'pending' AND name = $2 AND actor = $3`, ["o1", "mail", "agent:test"]))
      .toContain("vitehub_owned_connection_approvals_pending_actor")

    for (let i = 0; i < 15; i++) {
      await pgStore.approvals.create(pendingApproval({
        action: "fetch",
        createdAt: new Date(baseMs),
        id: `pg-legacy-del-${i}`,
        input: { kind: "fetch", method: "POST", url: "https://mail.example.com/mcp" },
      }))
      await pgStore.approvals.create(pendingApproval({
        action: "fetch",
        createdAt: new Date(baseMs),
        id: `pg-legacy-keep-${i}`,
        input: { kind: "fetch", method: "POST", url: "https://mail.example.com/other" },
      }))
    }
    pg.reset()
    await pgStore.approvals.recover(new Date(baseMs + 15 * 60_000).toISOString(), async approval => approval.id.startsWith("pg-legacy-del-"))
    expect(pg.stats().rtts).toBeLessThanOrEqual(8)
    expect(await pgStore.approvals.get("pg-legacy-del-0")).toBeUndefined()
    expect(await pgStore.approvals.get("pg-legacy-keep-0")).toBeDefined()
    const pgRemaining = await pg.pg.query<{ count: string }>("SELECT COUNT(*) AS count FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND status IN ('executed', 'failed', 'denied')")
    expect(Number(pgRemaining.rows[0]!.count)).toBe(50)
  })

  it("batches store.rotate() on SQLite and PGlite and preserves exact CAS skipped counts on concurrent writes", async () => {
    const sq = openMeteredSqlite()
    const sqSeed = createDatabaseConnectionStore({ activityRetention: false, db: sq.db, encryptionKeys: [keyA] })
    for (let i = 0; i < 120; i++) {
      await sqSeed.approvals.create(pendingApproval({ id: `app-${String(i).padStart(3, "0")}`, input: { n: i } }))
    }
    for (let i = 0; i < 30; i++) {
      await sqSeed.authorizations.put({
        actor: "user:owner",
        expiresAt: Date.now() + 60_000,
        name: "mail",
        redirectUri: "https://app.example/cb",
        state: `state-${String(i).padStart(3, "0")}`,
        verifier: `verifier-${i}`,
      })
    }

    let sqInjected = false
    const sqBase = sq.db as unknown as { all: (q: SQL) => unknown, batch: (items: unknown[]) => Promise<unknown[]>, run: (q: SQL) => unknown }
    const sqRacingDb: EnvDatabase = {
      all: (q: SQL) => sqBase.all(q),
      run: (q: SQL) => sqBase.run(q),
      async batch(items: unknown[]) {
        if (!sqInjected && items.length === 50) {
          sqInjected = true
          await sq.client.execute("UPDATE vitehub_connection_approvals SET input = 'concurrent-write' WHERE id IN ('app-000', 'app-001', 'app-002')")
        }
        return await sqBase.batch(items)
      },
    } as unknown as EnvDatabase
    const sqRotated = createDatabaseConnectionStore({ activityRetention: false, db: sqRacingDb, encryptionKeys: [keyB, keyA] })
    await sqRotated.state.get("mail")
    sq.reset()
    expect(await sqRotated.rotate!()).toEqual({ rotated: 147, skipped: 3 })
    expect(sq.stats().rtts).toBeLessThan(15)
    const sqKept = await sq.client.execute("SELECT input FROM vitehub_connection_approvals WHERE id = 'app-000'")
    expect(sqKept.rows[0]!.input).toBe("concurrent-write")
    const sqVerify = createDatabaseConnectionStore({ activityRetention: false, db: sq.db, encryptionKeys: [keyB] })
    expect((await sqVerify.approvals.get("app-005"))?.input).toEqual({ n: 5 })
    expect((await sqVerify.authorizations.take("state-005"))?.verifier).toBe("verifier-5")

    const pg = openMeteredPglite()
    const pgSeed = createDatabaseConnectionStore({ activityRetention: false, db: pg.db, encryptionKeys: [keyA], owner: "o1" })
    for (let i = 0; i < 120; i++) {
      await pgSeed.approvals.create(pendingApproval({ id: `app-${String(i).padStart(3, "0")}`, input: { n: i } }))
    }
    for (let i = 0; i < 20; i++) {
      await pgSeed.authorizations.put({
        actor: "user:owner",
        expiresAt: Date.now() + 60_000,
        name: "mail",
        redirectUri: "https://app.example/cb",
        state: `state-${String(i).padStart(3, "0")}`,
        verifier: `verifier-${i}`,
      })
    }

    let pgInjected = false
    let pgRotateRtts = 0
    const pgRacingDb: EnvPostgresDatabase = {
      async execute(query) {
        pgRotateRtts++
        const built = pgDialect.sqlToQuery(query)
        if (!pgInjected && built.sql.startsWith("UPDATE \"vitehub_owned_connection_approvals\"")) {
          pgInjected = true
          await pg.pg.query("UPDATE vitehub_owned_connection_approvals SET input = 'concurrent-write' WHERE owner_id = 'o1' AND id IN ('app-000', 'app-001')")
        }
        return await pg.pg.query(built.sql, built.params)
      },
    }
    const pgRotated = createDatabaseConnectionStore({ activityRetention: false, db: pgRacingDb, encryptionKeys: [keyB, keyA], owner: "o1" })
    await pgRotated.state.get("mail")
    pgRotateRtts = 0
    expect(await pgRotated.rotate!()).toEqual({ rotated: 138, skipped: 2 })
    expect(pgRotateRtts).toBeLessThan(15)
    const pgKept = await pg.pg.query<{ input: string }>("SELECT input FROM vitehub_owned_connection_approvals WHERE owner_id = 'o1' AND id = 'app-000'")
    expect(pgKept.rows[0]!.input).toBe("concurrent-write")
    const pgVerify = createDatabaseConnectionStore({ activityRetention: false, db: pg.db, encryptionKeys: [keyB], owner: "o1" })
    expect((await pgVerify.approvals.get("app-005"))?.input).toEqual({ n: 5 })
    expect((await pgVerify.authorizations.take("state-005"))?.verifier).toBe("verifier-5")
  })

  it("skips reconcile during forgetAll, keeps shared OAuth records intact on partial failure, and runs revocations concurrently", async () => {
    const sq = openMeteredSqlite()
    const store = createDatabaseConnectionStore({ db: sq.db, encryptionKeys: [keyA], owner: "o1" })
    const def = defineConnection({
      provider: {
        authorizationEndpoint: "https://auth.example.com/authorize",
        clientId: "cid",
        id: "mail",
        revocationEndpoint: "https://auth.example.com/revoke",
        tokenEndpoint: "https://auth.example.com/token",
      },
      scopes: ["openid"],
    })
    const defs = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`conn-${String(i).padStart(2, "0")}`, def]))
    let activeRevokes = 0
    let peakRevokes = 0
    const fetchProvider: typeof fetch = async (input) => {
      const url = input instanceof Request ? input.url : input.toString()
      if (url === "https://auth.example.com/token") {
        return Response.json({ access_token: "acc-1", expires_in: 3600, id_token: "acct-1", refresh_token: "ref-1", scope: "openid", token_type: "Bearer" })
      }
      if (url === "https://auth.example.com/revoke") {
        activeRevokes++
        peakRevokes = Math.max(peakRevokes, activeRevokes)
        await new Promise(res => setTimeout(res, 10))
        activeRevokes--
        return new Response(null, { status: 200 })
      }
      return Response.json({ ok: true })
    }
    const runtime = createConnectionsRuntime({ definitions: defs, fetch: fetchProvider, store })
    for (const name of Object.keys(defs)) {
      const { state } = await runtime.authorize({ actor: "user:owner", name, redirectUri: "http://127.0.0.1:8976/callback" })
      await runtime.complete({ actor: "user:owner", code: "c1", state })
    }
    await store.secrets.replace({ expectedRevision: null, key: "connections-client/shared", value: JSON.stringify({ clientId: "shared" }) })
    await store.secrets.replace({ expectedRevision: null, key: "connections-server/shared", value: JSON.stringify({ issuer: "https://auth.example.com" }) })

    const reconcileSpy = vi.spyOn(store.removal!, "reconcile")
    await sq.client.execute("CREATE TRIGGER block_conn_05 BEFORE DELETE ON vitehub_owned_connection_state WHEN OLD.name = 'conn-05' BEGIN SELECT RAISE(ABORT, 'blocked-05'); END")
    await expect(runtime.forgetAll({ actor: "user:owner" })).rejects.toThrow()
    expect(reconcileSpy).not.toHaveBeenCalled()
    expect(peakRevokes).toBeGreaterThan(1)
    expect(peakRevokes).toBeLessThanOrEqual(5)
    expect(await store.secrets.read("connections-client/shared")).toBeDefined()
    expect(await store.secrets.read("connections-server/shared")).toBeDefined()
    expect(await store.secrets.read("connection/conn-05")).toBeDefined()
    expect(await store.secrets.read("connection/conn-00")).toBeUndefined()

    await sq.client.execute("DROP TRIGGER block_conn_05")
    const freshStore = createDatabaseConnectionStore({ db: sq.db, encryptionKeys: [keyA], owner: "o1" })
    const freshRuntime = createConnectionsRuntime({ definitions: defs, fetch: fetchProvider, now: () => Date.now() + 61_000, store: freshStore })
    const remaining = await freshRuntime.forgetAll({ actor: "user:owner" })
    expect(remaining).toEqual([{ confirmed: false, name: "conn-05" }])
    expect(await freshStore.secrets.read("connections-client/shared")).toBeUndefined()
    expect(await freshStore.secrets.read("connections-server/shared")).toBeUndefined()
  })

  it("omits encrypted input column and performs 0 AES-GCM decrypts on approval-summaries while falling back when wrapped", async () => {
    const sq = openMeteredSqlite()
    const store = createDatabaseConnectionStore({ db: sq.db, encryptionKeys: [keyA] })
    const runtime = createConnectionsRuntime({ definitions: { mail: mailConnection() }, store })
    for (let i = 0; i < 105; i++) {
      await store.approvals.create(pendingApproval({
        action: "fetch",
        createdAt: new Date(),
        id: `sum-${String(i).padStart(3, "0")}`,
        input: { body: "secret-payload-data", kind: "fetch", method: "POST", url: "https://mail.example.com/send" },
      }))
    }
    const { handler } = createTestHandler({ runtime: () => runtime })

    const decryptSpy = vi.spyOn(crypto.subtle, "decrypt")
    sq.reset()
    const firstResponse = await handler.fetch(postAction({ action: "approval-summaries", name: "mail", status: "pending" }))
    expect(firstResponse.status).toBe(200)
    const firstPage = await firstResponse.json() as { approvals: Array<Record<string, unknown>>, nextCursor?: string }
    expect(firstPage.approvals).toHaveLength(100)
    expect(firstPage.nextCursor).toBe("sum-005")
    expect(firstPage.approvals[0]).not.toHaveProperty("input")
    expect(decryptSpy).not.toHaveBeenCalled()
    const listSelect = sq.stats().queries.find(q => q.sql.includes("ORDER BY sequence DESC LIMIT 101"))
    expect(listSelect?.sql).toBeDefined()
    expect(listSelect!.sql).not.toContain("input")

    const secondResponse = await handler.fetch(postAction({ action: "approval-summaries", before: firstPage.nextCursor, name: "mail", status: "pending" }))
    const secondPage = await secondResponse.json() as { approvals: Array<Record<string, unknown>>, nextCursor?: string }
    expect(secondPage.approvals).toHaveLength(5)
    expect(secondPage.nextCursor).toBeUndefined()
    expect(decryptSpy).not.toHaveBeenCalled()

    const approvalsSpy = vi.spyOn(runtime, "approvals")
    const spiedResponse = await handler.fetch(postAction({ action: "approval-summaries", name: "mail", status: "pending" }))
    expect(spiedResponse.status).toBe(200)
    expect(approvalsSpy).toHaveBeenCalledTimes(1)
  })

  it("folds Postgres connectedUse() into 1 pre-HTTP CTE RTT and preserves disconnected and tamper invariants", async () => {
    const pg = openMeteredPglite()
    const store = createDatabaseConnectionStore({ activityRetention: false, db: pg.db, encryptionKeys: [keyA], owner: "o1" })
    const test = createTestRuntime(mailConnection(), store)

    await store.state.get("mail")
    pg.reset()
    await expect(test.runtime.client("mail", {}).fetch("https://mail.example.com/mail/v1/users/me/labels")).rejects.toMatchObject({
      code: "CONNECTIONS_NOT_CONNECTED",
    })
    expect(pg.stats().rtts).toBe(1)
    expect((await pg.pg.query("SELECT id FROM vitehub_env_activity")).rows).toEqual([])

    await connect(test)
    await pg.pg.exec("DELETE FROM vitehub_env_activity")

    let preHttpRtts = -1
    const meteredRuntime = createConnectionsRuntime({
      definitions: { mail: mailConnection() },
      fetch: async (input, init) => {
        preHttpRtts = pg.stats().rtts
        return await test.provider.fetch(input, init)
      },
      now: () => test.now.value,
      store,
    })
    const client = meteredRuntime.client("mail", {})

    pg.reset()
    const coldResp = await client.fetch("https://mail.example.com/mail/v1/users/me/labels")
    expect(coldResp.status).toBe(200)
    expect(preHttpRtts).toBe(1)
    expect(pg.stats().rtts).toBe(2)

    const decryptSpy = vi.spyOn(crypto.subtle, "decrypt")
    preHttpRtts = -1
    pg.reset()
    const warmResp = await client.fetch("https://mail.example.com/mail/v1/users/me/labels")
    expect(warmResp.status).toBe(200)
    expect(preHttpRtts).toBe(1)
    expect(pg.stats().rtts).toBe(2)
    expect(decryptSpy).not.toHaveBeenCalled()
    decryptSpy.mockRestore()

    const events = await store.access.activity({ key: "connection/mail", limit: 10 })
    expect(events.map(e => e.outcome)).toEqual(["succeeded", "started", "succeeded", "started"])

    await pg.pg.exec("DELETE FROM vitehub_env_activity")
    const currentState = (await store.state.get("mail"))!
    await store.state.put({ ...currentState, status: "reauth_required" })
    pg.reset()
    await expect(client.fetch("https://mail.example.com/mail/v1/users/me/labels")).rejects.toMatchObject({
      code: "CONNECTIONS_NEEDS_RECONNECT",
    })
    expect(pg.stats().rtts).toBe(1)
    expect((await pg.pg.query("SELECT id FROM vitehub_env_activity")).rows).toEqual([])

    await store.state.put({ ...currentState, status: "connected" })
    const [{ payload }] = (await pg.pg.query<{ payload: string }>("SELECT payload FROM vitehub_env_secrets WHERE namespace = 'connections:o1' AND key = 'connection/mail'")).rows
    const mid = Math.floor(payload.length / 2)
    const tampered = `${payload.slice(0, mid)}${payload[mid] === "0" ? "1" : "0"}${payload.slice(mid + 1)}`
    await pg.pg.query("UPDATE vitehub_env_secrets SET payload = $1 WHERE namespace = 'connections:o1' AND key = 'connection/mail'", [tampered])
    await expect(client.fetch("https://mail.example.com/mail/v1/users/me/labels")).rejects.toMatchObject({
      code: "ENV_BRIDGE_OPERATION_FAILED",
    })
    const tamperEvents = await store.access.activity({ key: "connection/mail", limit: 10 })
    expect(tamperEvents.map(e => e.outcome)).toEqual(["failed", "started"])
  })
})
