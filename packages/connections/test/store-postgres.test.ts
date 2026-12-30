import { createDatabaseEnvStore } from "@vite-hub/env/database"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { sql } from "drizzle-orm"
import { drizzle as drizzleNative } from "drizzle-orm/postgres"
import { createPool } from "drizzle-orm/postgres/client/node"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createDatabaseConnectionStore } from "../src/store.ts"
import { defineDatabase } from "../../database/src/definition.ts"
import { createDriverPostgresDatabase } from "../../database/src/runtime/postgres-database.ts"
import { activityEvent, pendingApproval } from "./support/store.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const encryptionKeys = [new Uint8Array(32).fill(4)]
const day = 24 * 60 * 60 * 1000
const tables = ["vitehub_connection_state", "vitehub_connection_authorizations", "vitehub_connection_approvals", "vitehub_connection_refresh_leases", "vitehub_env_secrets", "vitehub_env_activity", "vitehub_env_grants", "vitehub_owned_connection_state", "vitehub_owned_connection_authorizations", "vitehub_owned_connection_approvals", "vitehub_owned_connection_refresh_leases", "vitehub_connection_oauth_refs"]

const client = url ? postgres(url, { max: 4, onnotice: () => {} }) : undefined
const db = client ? drizzle({ client }) : undefined

afterAll(async () => {
  await client?.end()
})

const approval = (id: string, name = "mail") => pendingApproval({ action: "messages.send", id, input: { to: "a@example.com" }, name })

describe.skipIf(!url)("Connection store on Postgres", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    for (const table of tables) await db!.execute(sql.raw(`DROP TABLE IF EXISTS ${table}`))
  })

  const create = (activityRetention?: Parameters<typeof createDatabaseConnectionStore>[0]["activityRetention"]) => createDatabaseConnectionStore({ activityRetention, db: db!, encryptionKeys })

  it("reads native Postgres integers through a cached store across requests", async () => {
    vi.stubGlobal("WebSocketPair", class {})
    onTestFinished(() => { vi.unstubAllGlobals() })
    const pools: ReturnType<typeof createPool>[] = []
    onTestFinished(async () => { await Promise.all(pools.map(pool => pool.end())) })
    const binding = "HYPERDRIVE"
    const database = createDriverPostgresDatabase(({ relations, url }) => {
      const pool = createPool({ url })
      pools.push(pool)
      return { db: drizzleNative({ client: pool, relations }), end: () => pool.end() }
    }, defineDatabase({ dialect: "postgresql", driver: "drizzle-postgres", schema: {} }), { binding })
    const inRequest = <T>(callback: () => T) => runWithActiveCloudflareEnv({ [binding]: { connectionString: url } }, callback)
    const store = await inRequest(async () => {
      const store = createDatabaseConnectionStore({ db: database, encryptionKeys })
      await store.approvals.create(approval("native"))
      return store
    })
    await pools.pop()?.end()
    await inRequest(async () => {
      expect(await store.approvals.pendingCounts(["mail"])).toEqual({ mail: 1 })
      const authorization = { actor: "user:local", expiresAt: Date.now() + 60_000, name: "mail", redirectUri: "https://app.example/callback", state: "native", verifier: "verifier" }
      await store.authorizations.put(authorization)
      expect(await store.authorizations.take(authorization.state)).toEqual(authorization)
      await store.authorizations.put(authorization)
      await database.execute(sql`UPDATE vitehub_connection_authorizations SET expires_at = 9007199254740993 WHERE state = 'native'`)
      await expect(store.authorizations.take(authorization.state)).rejects.toMatchObject({ name: "ValiError" })
    })
  })

  it("stores tokens with revisions and rotates them to a new key", async () => {
    const store = create()
    const first = await store.secrets.replace({ key: "connection/mail", value: "token", expectedRevision: null })
    await expect(store.secrets.replace({ key: "connection/mail", value: "other", expectedRevision: null })).rejects.toMatchObject({ code: "ENV_BRIDGE_CONFLICT" })
    const second = await store.secrets.replace({ key: "connection/mail", value: "token-2", expectedRevision: first.revision })
    expect(await store.secrets.read("connection/mail")).toEqual({ revision: second.revision, value: "token-2" })

    const rotated = createDatabaseConnectionStore({ db: db!, encryptionKeys: [new Uint8Array(32).fill(5), ...encryptionKeys] })
    expect(await rotated.rotate!()).toEqual({ rotated: 1, skipped: 0 })
    expect(await createDatabaseConnectionStore({ db: db!, encryptionKeys: [new Uint8Array(32).fill(5)] }).secrets.read("connection/mail")).toEqual({ revision: second.revision, value: "token-2" })
  })

  it("keeps Connection state and writes it only at the token revision", async () => {
    const store = create()
    const written = await store.secrets.replace({ key: "connection/mail", value: "token", expectedRevision: null })
    const state = { name: "mail", scopes: ["mail.read"], status: "connected" as const, updatedAt: "2026-09-30T00:00:00Z", chatgpt: { clientId: "client" } }
    await store.state.put(state)
    expect(await store.state.get("mail")).toEqual(state)
    expect(await store.state.putForToken({ ...state, status: "revoked" }, written.revision)).toBe(true)
    expect(await store.state.putForToken({ ...state, status: "connected" }, "stale")).toBe(false)
    expect((await store.state.get("mail"))?.status).toBe("revoked")
  })

  it("takes an authorization once and drops expired ones", async () => {
    const store = create()
    const now = Date.now()
    const authorization = { actor: "user:local", expiresAt: now + 60_000, name: "mail", redirectUri: "https://app.example.com/cb", state: "console_one", url: "https://auth.example.com/go", verifier: "verifier", client: { id: "id", key: "key" } }
    await store.authorizations.put(authorization)
    expect(await store.authorizations.pending({ actor: "user:local", name: "mail", now, redirectUri: authorization.redirectUri })).toEqual(authorization)
    expect(await store.authorizations.take("console_one")).toEqual(authorization)
    expect(await store.authorizations.take("console_one")).toBeUndefined()
    await store.authorizations.put({ ...authorization, expiresAt: now - 1, state: "console_old" })
    await store.authorizations.put({ ...authorization, state: "console_two" })
    expect(await store.authorizations.take("console_old")).toBeUndefined()
  })

  it("claims, expires, and releases refresh leases", async () => {
    const store = create()
    const lease = { expiresAt: Date.now() + 60_000, name: "mail", now: Date.now(), owner: "a", revision: "r1" }
    expect(await store.refreshLeases.claim(lease)).toBe("acquired")
    expect(await store.refreshLeases.claim({ ...lease, owner: "b" })).toBe("busy")
    expect(await store.refreshLeases.claim({ ...lease, now: lease.expiresAt + 1, owner: "b" })).toBe("expired")
    await store.refreshLeases.release("mail", "b")
    expect(await store.refreshLeases.claim({ ...lease, owner: "b" })).toBe("busy")
    await store.refreshLeases.release("mail", "a")
    expect(await store.refreshLeases.claim({ ...lease, owner: "c" })).toBe("acquired")
  })

  it("tells one of two concurrent claims to wait while the other takes over a repeatable refresh", async () => {
    const [first, second] = [create(), create()]
    let { revision } = await first.secrets.replace({ expectedRevision: null, key: "connection/mail", value: "token" })
    await second.secrets.read("connection/mail")
    for (let round = 0; round < 200; round++) {
      expect(await first.refreshLeases.claim({ expiresAt: 10, name: "mail", now: 0, owner: "repeatable:stopped", revision })).toBe("acquired")
      const claims = [first, second].map((store, index) => store.refreshLeases.claim({ expiresAt: 30, name: "mail", now: 20, owner: `next-${index}`, revision }))
      expect(await Promise.all(claims)).not.toContain("expired")
      revision = (await first.secrets.read("connection/mail"))!.revision!
      for (const owner of ["next-0", "next-1"]) await first.refreshLeases.release("mail", owner)
    }
  })

  it("runs the approval life cycle with cursors, counts, and leases", async () => {
    const store = create()
    for (const id of ["a", "b", "c"]) await store.approvals.create(approval(id, id === "c" ? "files" : "mail"))
    expect((await store.approvals.list({})).approvals.map(item => item.id)).toEqual(["c", "b", "a"])
    expect((await store.approvals.list({ before: "c", name: "mail" })).approvals.map(item => item.id)).toEqual(["b", "a"])
    expect(await store.approvals.pendingCounts(["mail", "files", "none"])).toEqual({ files: 1, mail: 2 })
    expect(await store.approvals.renew("a", "2026-09-30T00:10:00.000Z")).toBe(false)
    expect(await store.approvals.transition("a", "pending", "approved", { decidedAt: "2026-09-30T00:01:00.000Z", decidedBy: "user:local", executionExpiresAt: "2026-09-30T00:05:00.000Z" })).toMatchObject({ id: "a", status: "approved" })
    expect(await store.approvals.transition("a", "pending", "denied")).toBeUndefined()
    expect(await store.approvals.renew("a", "2026-09-30T00:10:00.000Z")).toBe(true)
    await store.approvals.recover("2026-09-30T00:20:00.000Z")
    expect(await store.approvals.get("a")).toMatchObject({ error: "CONNECTIONS_EXECUTION_UNKNOWN", status: "failed" })
    expect(await store.approvals.get("b")).toMatchObject({ input: { to: "a@example.com" }, status: "pending" })
  })

  it("pages more than 100 approvals", async () => {
    const store = create()
    for (let index = 0; index < 101; index++) await store.approvals.create(approval(`id-${index}`))
    const page = await store.approvals.list({})
    expect(page.approvals).toHaveLength(100)
    expect(page.nextCursor).toBe("id-1")
  })

  it("limits the requests of one actor that wait for approval", async () => {
    const store = create()
    await store.approvals.create(approval("first"))
    await db!.execute(sql`INSERT INTO vitehub_connection_approvals (id, name, actor, action, input, status, created_at) SELECT 'waiting-' || n, name, actor, action, input, status, created_at FROM vitehub_connection_approvals, generate_series(2, 500) AS n`)
    await expect(store.approvals.create(approval("over"))).rejects.toMatchObject({ code: "CONNECTIONS_DENIED" })
    await store.approvals.create(approval("other", "calendar"))
    expect(await store.approvals.pendingCounts(["mail", "calendar"])).toEqual({ calendar: 1, mail: 500 })
    await store.approvals.transition("first", "pending", "denied")
    await store.approvals.create(approval("next"))
  })

  it("prunes activity by age and count and keeps other namespaces", async () => {
    const store = create({ maxRecords: 2 })
    const envStore = createDatabaseEnvStore({ db: db!, encryptionKeys, namespace: "connections" })
    const other = createDatabaseEnvStore({ db: db!, encryptionKeys, namespace: "other" })
    const old = activityEvent({ ageMs: 15 * day })
    const events = [activityEvent(), activityEvent(), activityEvent()]
    const otherOld = activityEvent({ timestamp: old.timestamp })
    await other.access.append(otherOld)
    await envStore.access.append(old)
    for (const item of events) await envStore.access.append(item)
    const current = activityEvent()
    await store.access.append(current)
    const rows = async (namespace: string) => (await db!.execute(sql`SELECT id FROM vitehub_env_activity WHERE namespace = ${namespace} ORDER BY sequence`) as unknown as { id: string }[]).map(row => row.id)
    expect(await rows("connections")).toEqual([events[2]!.id, current.id])
    expect(await rows("other")).toEqual([otherOld.id])
  })

  it("reads activity and grants through the bridge store", async () => {
    const store = create(false)
    const first = activityEvent()
    const second = activityEvent()
    await store.access.append(first)
    await store.access.append(second)
    expect((await store.access.activity({ before: second.id, key: "connection/mail", limit: 10 })).map(item => item.id)).toEqual([first.id])
    const grant = { actor: { id: "agent", kind: "agent" as const }, key: "connection/mail", permissions: ["use" as const] }
    await store.access.setGrant(grant)
    expect(await store.access.grants("connection/mail")).toEqual([grant])
    await store.access.revokeGrant(grant.actor, "connection/mail")
    expect(await store.access.grants("connection/mail")).toEqual([])
  })

  it("names every stored Connection and clears the rest of one owner", async () => {
    const open = (owner: string) => createDatabaseConnectionStore({ db: db!, encryptionKeys, owner })
    const first = open("one")
    const second = open("two")
    for (const store of [first, second]) {
      await store.approvals.create(approval("waiting", "notes"))
      await store.secrets.replace({ key: "connection/mail", value: "token", expectedRevision: null })
      await store.access.append(activityEvent())
    }
    expect(await first.removal!.names!()).toEqual([{ emptied: false, name: "mail" }, { emptied: false, name: "notes" }])
    await first.removal!.clear!()
    expect(await db!.execute(sql`SELECT namespace FROM vitehub_env_activity`)).toEqual([{ namespace: "connections:two" }])
  })

  it("creates its tables once when two stores start together", async () => {
    await Promise.all([create(), create()].map(store => store.state.get("mail")))
  })
})
