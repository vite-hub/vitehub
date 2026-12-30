import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { Miniflare } from "miniflare"
import { join } from "node:path"
import * as v from "valibot"
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { seal, unseal } from "../src/index.ts"
import { createSealUses, takeSealUse } from "../src/seal-uses.ts"
import { openTestDb } from "./support/database.ts"

import type { SealUseCount } from "../src/seal-uses.ts"
import { flipBase64UrlByte as flip, stubEnv, tempDir, useFakeTimers } from "./support/env.ts"

const root = "seal-test-root-secret-at-least-32-characters"

async function sharedDatabase() {
  const dir = await tempDir("vitehub-seal-uses-")
  const url = `file:${join(dir, "app.db")}`
  return () => openTestDb(url)
}

beforeEach(() => {
  stubEnv("VITEHUB_SECRET", root)
  stubEnv("NUXT_APP_SECRET", "")
})

describe("seal with uses", () => {
  it("opens once, then returns ENV_SEAL_USED_UP", async () => {
    const { db } = (await sharedDatabase())()
    const link = await seal("app:share", { token: "sk_live_123" }, { uses: 1, db })
    expect(await unseal("app:share", link, { db })).toEqual([undefined, { token: "sk_live_123" }])
    const [error, value] = await unseal("app:share", link, { db })
    expect(value).toBeUndefined()
    expect(error).toMatchObject({
      code: "ENV_SEAL_USED_UP",
      docs: "https://vitehub.dev/docs/env/diagnostics/env_seal_used_up",
    })
    expect(error?.fix).toContain("Seal a new value")
  })

  it("opens N times across instances", async () => {
    const connect = await sharedDatabase()
    const link = await seal("app:share", "hello", { uses: 3, db: connect().db })
    const results = []
    for (let read = 0; read < 4; read++) results.push((await unseal("app:share", link, { db: connect().db }))[0]?.code)
    expect(results).toEqual([undefined, undefined, undefined, "ENV_SEAL_USED_UP"])
  })

  it("gives the last use to exactly one of two concurrent reads", async () => {
    const connect = await sharedDatabase()
    for (let round = 0; round < 10; round++) {
      const link = await seal("app:share", { round }, { uses: 1, db: connect().db })
      const results = await Promise.all([connect(), connect()].map(({ db }) => unseal("app:share", link, { db })))
      expect(results.filter(([error]) => !error)).toEqual([[undefined, { round }]])
      expect(results.filter(([error]) => error?.code === "ENV_SEAL_USED_UP")).toHaveLength(1)
    }
  })

  it("returns ENV_SEAL_EXPIRED after the ttl, and deletes the row", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const { client, db } = (await sharedDatabase())()
    const link = await seal("app:share", "hello", { uses: 5, ttl: "1m", db })
    vi.setSystemTime(Date.now() + 61_000)
    const [error] = await unseal("app:share", link, { db })
    expect(error?.code).toBe("ENV_SEAL_EXPIRED")
    expect((await client.execute("SELECT * FROM vitehub_env_seal_uses")).rows).toEqual([])
  })

  it("reports expiry and deletes the row when validation crosses the deadline", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const { client, db } = (await sharedDatabase())()
    const link = await seal("app:share", "hello", { uses: 2, ttl: "1m", db })
    const schema = v.pipe(v.string(), v.transform(value => {
      vi.setSystemTime(Date.now() + 61_000)
      return value
    }))
    const [error] = await unseal("app:share", link, { db, schema })
    expect(error?.code).toBe("ENV_SEAL_EXPIRED")
    expect((await client.execute("SELECT * FROM vitehub_env_seal_uses")).rows).toEqual([])
  })

  it("rejects a use when the database update finishes after expiry", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const { client, db } = (await sharedDatabase())()
    const link = await seal("app:share", "hello", { uses: 2, ttl: "1m", db })
    const delayed = {
      async all(query: string) {
        if (query.startsWith("UPDATE")) vi.setSystemTime(Date.now() + 61_000)
        return await db.all(query)
      },
    }
    const [error, value] = await unseal("app:share", link, { db: delayed })
    expect(error?.code).toBe("ENV_SEAL_EXPIRED")
    expect(value).toBeUndefined()
    expect((await client.execute("SELECT * FROM vitehub_env_seal_uses")).rows).toEqual([])
  })

  it("keeps only an id, the uses, and the expiry in the database", async () => {
    const { client, db } = (await sharedDatabase())()
    await seal("app:share", { token: "sk_live_secret_value" }, { uses: 2, ttl: "1m", db })
    const { columns, rows } = await client.execute("SELECT * FROM vitehub_env_seal_uses")
    expect(columns).toEqual(["id", "uses", "expires_at"])
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain("sk_live")
    expect(rows[0]).toMatchObject({ id: expect.stringMatching(/^[\da-f]{32}$/), uses: 2 })
  })

  it("deletes the row when the last use is taken", async () => {
    const { client, db } = (await sharedDatabase())()
    const link = await seal("app:share", "hello", { uses: 1, db })
    await unseal("app:share", link, { db })
    expect((await client.execute("SELECT * FROM vitehub_env_seal_uses")).rows).toEqual([])
  })

  it.each([
    ["the version", 0],
    ["the expiry", 8],
    ["the id", 20],
    ["the IV", 32],
    ["the ciphertext", 50],
  ])("returns ENV_SEAL_INVALID when %s changes and keeps the use", async (_part, index) => {
    const { db } = (await sharedDatabase())()
    const link = await seal("app:share", { role: "member" }, { uses: 1, ttl: "1m", db })
    expect((await unseal("app:share", flip(link, index), { db }))[0]?.code).toBe("ENV_SEAL_INVALID")
    expect(await unseal("app:share", link, { db })).toEqual([undefined, { role: "member" }])
  })

  it("keeps the use when the value does not match the schema", async () => {
    const { db } = (await sharedDatabase())()
    const link = await seal("app:share", { role: "member" }, { uses: 1, db })
    expect((await unseal("app:share", link, { db, schema: v.object({ role: v.number() }) }))[0]?.code).toBe("ENV_SEAL_SCHEMA_MISMATCH")
    expect(await unseal("app:share", link, { db, schema: v.object({ role: v.string() }) })).toEqual([undefined, { role: "member" }])
  })

  it("throws ENV_SEAL_ARGUMENT_INVALID for uses without a db, and for a counted value read without one", async () => {
    const { db } = (await sharedDatabase())()
    await expect(seal("app:share", "hello", { uses: 1 })).rejects.toMatchObject({ code: "ENV_SEAL_ARGUMENT_INVALID" })
    for (const uses of [0, -1, 1.5, Number.NaN]) {
      await expect(seal("app:share", "hello", { uses, db })).rejects.toMatchObject({ code: "ENV_SEAL_ARGUMENT_INVALID" })
    }
    const link = await seal("app:share", "hello", { uses: 1, db })
    await expect(unseal("app:share", link)).rejects.toMatchObject({ code: "ENV_SEAL_ARGUMENT_INVALID" })
  })

  it("rejects an unauthenticated counted header without requiring a db", async () => {
    const sealed = await seal("app:share", { message: "a sufficiently long ordinary JSON payload" })
    const bytes = Buffer.from(sealed, "base64url")
    bytes[0] = 2
    expect((await unseal("app:share", bytes.toString("base64url")))[0]?.code).toBe("ENV_SEAL_INVALID")

    const { db } = (await sharedDatabase())()
    const counted = await seal("app:share", "hello", { uses: 1, db })
    expect((await unseal("app:share", flip(counted, 13)))[0]?.code).toBe("ENV_SEAL_INVALID")
  })

  it("still opens a value without uses any number of times, with or without a db", async () => {
    const { db } = (await sharedDatabase())()
    const sealed = await seal("app:share", "hello")
    expect(await unseal("app:share", sealed, { db })).toEqual([undefined, "hello"])
    expect(await unseal("app:share", sealed)).toEqual([undefined, "hello"])
  })

  it("skips the cleanup DELETE while uses remain and deletes on the last use", async () => {
    const { client, db } = (await sharedDatabase())()
    const queries: string[] = []
    const recordingDb = {
      all: async (query: string) => {
        queries.push(query)
        return await db.all(query)
      },
    }
    const link = await seal("app:share", "hello", { uses: 3, db: recordingDb })
    queries.length = 0

    expect(await unseal("app:share", link, { db: recordingDb })).toEqual([undefined, "hello"])
    expect(queries).toHaveLength(1)
    expect(queries[0]).toMatch(/^UPDATE vitehub_env_seal_uses/)

    queries.length = 0
    expect(await unseal("app:share", link, { db: recordingDb })).toEqual([undefined, "hello"])
    expect(queries).toHaveLength(1)

    queries.length = 0
    expect(await unseal("app:share", link, { db: recordingDb })).toEqual([undefined, "hello"])
    expect(queries).toHaveLength(2)
    expect(queries[1]).toMatch(/^DELETE FROM vitehub_env_seal_uses/)
    expect((await client.execute("SELECT * FROM vitehub_env_seal_uses")).rows).toEqual([])
  })

  it("creates a partial expires_at index, throttles sweeps to 60s, and bounds each sweep to 500 rows", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const { client, db } = (await sharedDatabase())()
    const queries: string[] = []
    const recordingDb = {
      all: async (query: string) => {
        queries.push(query)
        return await db.all(query)
      },
    }

    await client.execute("CREATE TABLE vitehub_env_seal_uses (id TEXT PRIMARY KEY, uses BIGINT NOT NULL, expires_at BIGINT)")
    await client.execute("CREATE INDEX vitehub_env_seal_uses_expires_at ON vitehub_env_seal_uses (expires_at)")
    await seal("app:share", "init", { uses: 1, ttl: "10m", db: recordingDb })
    const indexRows = (await client.execute("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'vitehub_env_seal_uses'")).rows
    expect(indexRows.map(row => row.name)).not.toContain("vitehub_env_seal_uses_expires_at")
    expect(indexRows).toContainEqual(expect.objectContaining({
      name: "vitehub_env_seal_uses_expires",
      sql: expect.stringMatching(/WHERE expires_at IS NOT NULL/i),
    }))

    queries.length = 0
    for (let i = 0; i < 5; i++) {
      await seal("app:share", `v-${i}`, { uses: 1, ttl: "10m", db: recordingDb })
    }
    expect(queries.filter(q => /^DELETE\b/i.test(q))).toHaveLength(0)
    expect(queries.filter(q => /^INSERT\b/i.test(q))).toHaveLength(5)

    const expiredAt = Date.now() - 1_000
    const batch = Array.from({ length: 600 }, (_, i) => ({
      sql: "INSERT INTO vitehub_env_seal_uses (id, uses, expires_at) VALUES (?, 1, ?)",
      args: [i.toString(16).padStart(32, "0"), expiredAt],
    }))
    await client.batch(batch, "write")

    vi.setSystemTime(Date.now() + 60_000)
    queries.length = 0
    await seal("app:share", "after-window", { uses: 1, ttl: "10m", db: recordingDb })
    expect(queries.filter(q => /^DELETE\b/i.test(q))).toHaveLength(1)
    const remainingExpired = Number((await client.execute(`SELECT COUNT(*) AS count FROM vitehub_env_seal_uses WHERE expires_at = ${expiredAt}`)).rows[0]!.count)
    expect(remainingExpired).toBe(100)

    await seal("app:share", "second-sweep", { uses: 1, ttl: "10m", db: recordingDb })
    expect(Number((await client.execute(`SELECT COUNT(*) AS count FROM vitehub_env_seal_uses WHERE expires_at = ${expiredAt}`)).rows[0]!.count)).toBe(0)
    await seal("app:share", "throttled-again", { uses: 1, ttl: "10m", db: recordingDb })
    expect(queries.filter(q => /^DELETE\b/i.test(q))).toHaveLength(2)
  })

  it("refuses to take a use from an expired row even before a sweep deletes it", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const { db } = (await sharedDatabase())()
    const id = "a".repeat(32)
    await createSealUses(db, id, 2 as SealUseCount, Date.now() + 1_000)

    expect(await takeSealUse(db, id)).toBe(true)
    vi.setSystemTime(Date.now() + 2_000)
    expect(await takeSealUse(db, id)).toBe(false)
  })

  it("uses a bounded ctid sweep with SKIP LOCKED on Postgres databases and throttles repeated writes", async () => {
    useFakeTimers({ toFake: ["Date"] })
    const queries: string[] = []
    const postgresDb = {
      execute: async (query: string) => {
        queries.push(query)
        return { rows: [] }
      },
    }

    await createSealUses(postgresDb, "1".repeat(32), 1 as SealUseCount, Date.now() + 60_000)
    await createSealUses(postgresDb, "2".repeat(32), 1 as SealUseCount, Date.now() + 60_000)

    expect(queries.some(q => q.includes("CREATE INDEX IF NOT EXISTS vitehub_env_seal_uses_expires") && q.includes("WHERE expires_at IS NOT NULL"))).toBe(true)
    const deletes = queries.filter(q => q.startsWith("WITH expired AS (DELETE"))
    expect(deletes).toHaveLength(1)
    expect(deletes[0]).toContain("ctid = ANY(ARRAY(SELECT ctid FROM vitehub_env_seal_uses")
    expect(deletes[0]).toContain("LIMIT 500 FOR UPDATE SKIP LOCKED")
  })
})

describe("seal with uses on D1", () => {
  it("takes each use once, also under concurrent reads", async () => {
    const worker = new Miniflare({
      compatibilityDate: "2026-07-30",
      d1Databases: ["DB"],
      modules: true,
      script: "export default { fetch: () => new Response() }",
    })
    onTestFinished(() => worker.dispose())
    const db = drizzleD1(await worker.getD1Database("DB"))
    const once = await seal("app:share", "hello", { uses: 1, db })
    expect(await unseal("app:share", once, { db })).toEqual([undefined, "hello"])
    expect((await unseal("app:share", once, { db }))[0]?.code).toBe("ENV_SEAL_USED_UP")

    const twice = await seal("app:share", "hello", { uses: 2, db })
    const results = await Promise.all([1, 2, 3, 4].map(() => unseal("app:share", twice, { db })))
    expect(results.filter(([error]) => !error)).toHaveLength(2)
    expect(results.filter(([error]) => error?.code === "ENV_SEAL_USED_UP")).toHaveLength(2)
  }, 30_000)

  it("batches DDL, createSealUses, and takeSealUse into 1 D1 RTT each", async () => {
    const worker = new Miniflare({
      compatibilityDate: "2026-07-30",
      d1Databases: ["DB"],
      modules: true,
      script: "export default { fetch: () => new Response() }",
    })
    onTestFinished(() => worker.dispose())
    const d1 = await worker.getD1Database("DB")
    const rawDb = drizzleD1(d1)
    let rtts = 0
    const rawTargets = new WeakMap<object, unknown>()
    const wrapLazy = <T extends PromiseLike<unknown>>(stmt: T): T => {
      const proxy = new Proxy(stmt as object, {
        get(target, prop, receiver) {
          if (prop === "then") {
            return (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
              rtts++
              return Promise.resolve(target).then(onFulfilled, onRejected)
            }
          }
          const value: unknown = Reflect.get(target, prop, receiver)
          return typeof value === "function" ? value.bind(target) : value
        },
      }) as T
      rawTargets.set(proxy as object, stmt)
      return proxy
    }
    const rawBatch = (rawDb as unknown as { batch: (items: unknown[]) => Promise<unknown[]> }).batch.bind(rawDb)
    const meteredDb = {
      all: (query: string) => wrapLazy(rawDb.all(query)),
      async batch(items: unknown[]) {
        rtts++
        return await rawBatch(items.map(item => (item && typeof item === "object" ? (rawTargets.get(item) ?? item) : item)))
      },
    }

    const cold = await seal("app:share", "hello", { uses: 1, db: meteredDb })
    expect(rtts).toBe(2)

    rtts = 0
    expect(await unseal("app:share", cold, { db: meteredDb })).toEqual([undefined, "hello"])
    expect(rtts).toBe(1)

    rtts = 0
    const warm = await seal("app:share", "world", { uses: 1, db: meteredDb })
    expect(rtts).toBe(1)
    expect(await unseal("app:share", warm, { db: meteredDb })).toEqual([undefined, "world"])
    expect(rtts).toBe(2)
    expect((await d1.prepare("SELECT * FROM vitehub_env_seal_uses").all()).results).toEqual([])
  }, 30_000)

  it("uses single-statement CTEs on Postgres databases", async () => {
    const executed: string[] = []
    const pgDb = {
      async execute(query: string) {
        executed.push(query)
        if (query.startsWith("WITH locked AS")) return { rows: [{ id: "ok" }] }
        return { rows: [] }
      },
    }
    const link = await seal("app:share", "hello", { uses: 1, db: pgDb })
    const afterSeal = executed.length
    expect(executed[afterSeal - 1]).toMatch(/^WITH expired AS \(DELETE FROM vitehub_env_seal_uses/)

    expect(await unseal("app:share", link, { db: pgDb })).toEqual([undefined, "hello"])
    expect(executed).toHaveLength(afterSeal + 1)
    expect(executed.at(-1)).toMatch(/^WITH locked AS \(SELECT id, uses FROM vitehub_env_seal_uses/)
  })
})
