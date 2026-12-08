import { randomUUID } from "node:crypto"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { createDatabaseEnvStore, listDatabaseEnvNamespaces } from "../src/database.ts"
import { seal, unseal } from "../src/index.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const schema = `env_stores_${randomUUID().replaceAll("-", "")}`
const admin = url ? postgres(url, { max: 1, onnotice: () => {} }) : undefined
const tables = ["vitehub_env_seal_uses", "vitehub_env_secrets", "vitehub_env_activity", "vitehub_env_grants"]
const clients: ReturnType<typeof postgres>[] = []

function connect() {
  const client = postgres(url!, { max: 2, connection: { search_path: schema }, onnotice: () => {} })
  clients.push(client)
  return drizzle({ client })
}

const db = url ? connect() : undefined

afterAll(async () => {
  try {
    await Promise.all(clients.map(client => client.end()))
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
  }
  finally {
    await admin?.end()
  }
})

describe.skipIf(!url)("Env stores on Postgres", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await admin!`CREATE SCHEMA ${admin!(schema)}`
  })

  beforeEach(async () => {
    vi.stubEnv("VITEHUB_SECRET", "seal-test-root-secret-at-least-32-characters")
    for (const table of tables) await db!.execute(sql.raw(`DROP TABLE IF EXISTS ${table}`))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it("opens a sealed value N times across instances, then returns ENV_SEAL_USED_UP", async () => {
    const link = await seal("app:share", "hello", { uses: 3, db: connect() })
    const results = []
    for (let read = 0; read < 4; read++) results.push((await unseal("app:share", link, { db: connect() }))[0]?.code)
    expect(results).toEqual([undefined, undefined, undefined, "ENV_SEAL_USED_UP"])
    expect(await db!.execute(sql`SELECT * FROM vitehub_env_seal_uses`)).toHaveLength(0)
  })

  it("gives the last use to exactly one of two concurrent reads", async () => {
    for (let round = 0; round < 10; round++) {
      const link = await seal("app:share", { round }, { uses: 1, db: connect() })
      const results = await Promise.all([connect(), connect()].map(other => unseal("app:share", link, { db: other })))
      expect(results.filter(([error]) => !error)).toEqual([[undefined, { round }]])
      expect(results.filter(([error]) => error?.code === "ENV_SEAL_USED_UP")).toHaveLength(1)
    }
  })

  it("decrements the largest safe integer use count exactly", async () => {
    const uses = Number.MAX_SAFE_INTEGER
    const link = await seal("app:share", "hello", { uses, db: connect() })
    expect(await unseal("app:share", link, { db: connect() })).toEqual([undefined, "hello"])
    expect(await db!.execute(sql`SELECT CAST(uses AS TEXT) AS uses FROM vitehub_env_seal_uses`))
      .toEqual([{ uses: String(uses - 1) }])
  })

  it("returns ENV_SEAL_EXPIRED after the ttl and keeps only an id, the uses, and the expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const fresh = connect()
    const link = await seal("app:share", { token: "sk_live_secret_value" }, { uses: 5, ttl: "1m", db: fresh })
    const rows = await db!.execute(sql`SELECT * FROM vitehub_env_seal_uses`)
    expect(rows).toHaveLength(1)
    expect(Object.keys(rows[0]!)).toEqual(["id", "uses", "expires_at"])
    expect(JSON.stringify(rows)).not.toContain("sk_live")
    vi.setSystemTime(Date.now() + 61_000)
    expect((await unseal("app:share", link, { db: fresh }))[0]?.code).toBe("ENV_SEAL_EXPIRED")
    expect(await db!.execute(sql`SELECT * FROM vitehub_env_seal_uses`)).toHaveLength(0)
  })

  it("keeps Env Bridge values, activity, and grants, and rotates the key", async () => {
    const encryptionKeys = [new Uint8Array(32).fill(1)]
    const store = createDatabaseEnvStore({ db: db!, encryptionKeys, namespace: "shop:production", previews: true })
    const first = await store.secrets.replace({ key: "STRIPE_KEY", value: "sk_live_1234567890", expectedRevision: null })
    expect(first.preview).toBe("sk_l••••7890")
    await expect(store.secrets.replace({ key: "STRIPE_KEY", value: "other", expectedRevision: null })).rejects.toMatchObject({ code: "ENV_BRIDGE_CONFLICT" })
    const second = await store.secrets.replace({ key: "STRIPE_KEY", value: "sk_live_0987654321", expectedRevision: first.revision })
    expect(await store.secrets.read("STRIPE_KEY")).toEqual({ value: "sk_live_0987654321", revision: second.revision })
    expect(await store.list()).toEqual([{ key: "STRIPE_KEY", revision: second.revision, updatedAt: second.updatedAt, preview: "sk_l••••4321" }])
    expect(await listDatabaseEnvNamespaces(db!, "shop:")).toEqual(["shop:production"])

    const actor = { id: "agent", kind: "agent" } as const
    for (const id of ["a", "b", "c"]) {
      await store.access.append({ action: "use", actor, id, key: "STRIPE_KEY", operationId: `op-${id}`, outcome: "succeeded", timestamp: new Date().toISOString() })
    }
    expect((await store.access.activity({ key: "STRIPE_KEY", limit: 2 })).map(event => event.id)).toEqual(["c", "b"])
    expect((await store.access.activity({ key: "STRIPE_KEY", before: "b", limit: 10 })).map(event => event.id)).toEqual(["a"])
    await store.access.setGrant({ actor, key: "STRIPE_KEY", permissions: ["use"] })
    await store.access.setGrant({ actor, key: "STRIPE_KEY", permissions: ["use", "inspect"] })
    expect(await store.access.grants("STRIPE_KEY")).toEqual([{ actor, key: "STRIPE_KEY", permissions: ["use", "inspect"] }])
    await store.access.revokeGrant(actor, "STRIPE_KEY")
    expect(await store.access.grants("STRIPE_KEY")).toEqual([])

    const rotated = createDatabaseEnvStore({ db: connect(), encryptionKeys: [new Uint8Array(32).fill(2), ...encryptionKeys], namespace: "shop:production" })
    expect(await rotated.rotate()).toEqual({ rotated: 1, skipped: 0 })
    expect(await rotated.rotate()).toEqual({ rotated: 0, skipped: 1 })
    expect(await rotated.secrets.read("STRIPE_KEY")).toEqual({ value: "sk_live_0987654321", revision: second.revision })
    expect(await rotated.remove("STRIPE_KEY")).toBe(true)
    expect(await rotated.remove("STRIPE_KEY")).toBe(false)
  })
})
