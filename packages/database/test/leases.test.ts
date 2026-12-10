import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { drizzle as drizzleNodePostgres } from "drizzle-orm/node-postgres"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import pg from "pg"
import postgres from "postgres"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { createDatabaseLeaseStore } from "../src/runtime/leases.ts"

import type { IdempotencyDatabase } from "../src/runtime/idempotency.ts"

vi.mock("@vite-hub/database/runtime/registry", () => import("../src/runtime/registry.ts"))
vi.mock("#vitehub/database/databases", () => ({
  default: {
    default: {
      config: {
        connection: { url: "file:unused.sqlite" },
        dialect: "sqlite",
        generatedSchemaFile: ".vitehub/database/schema/default.ts",
        migrationsDir: "server/databases/default/migrations",
        mode: "default",
        name: "default",
        orm: "drizzle",
      },
      relations: {},
      schema: {},
    },
  },
}))

afterEach(() => {
  vi.restoreAllMocks()
})

function createD1(): object {
  const sqlite = new DatabaseSync(":memory:")
  const statement = (query: string, params: unknown[] = []) => ({
    bind: (...values: unknown[]) => statement(query, values),
    all: async () => ({ results: sqlite.prepare(query).all(...params as never[]), success: true, meta: {} }),
    raw: async () => sqlite.prepare(query).all(...params as never[]).map(row => Object.values(row)),
    run: async () => ({ results: [], success: true, meta: sqlite.prepare(query).run(...params as never[]) }),
  })
  return { prepare: (query: string) => statement(query), batch: async () => [] }
}

const pglite = new PGlite()
const server = process.env.VITEHUB_TEST_POSTGRES_URL ? postgres(process.env.VITEHUB_TEST_POSTGRES_URL, { onnotice: () => {} }) : undefined
const pool = process.env.VITEHUB_TEST_POSTGRES_URL ? new pg.Pool({ connectionString: process.env.VITEHUB_TEST_POSTGRES_URL }) : undefined
afterAll(async () => {
  await pglite.close()
  await server?.end()
  await pool?.end()
})

const drivers: [string, () => Promise<IdempotencyDatabase>][] = [
  ["libSQL", async () => drizzleLibsql({ client: createClient({ url: ":memory:" }) })],
  ["D1", async () => drizzleD1(createD1() as never)],
  ["PGlite", async () => {
    await pglite.exec("DROP TABLE IF EXISTS vitehub_leases")
    return drizzlePglite({ client: pglite })
  }],
  ...server && pool
    ? [
        ["postgres.js", async () => {
          await server`DROP TABLE IF EXISTS vitehub_leases`
          return drizzlePostgres({ client: server })
        }],
        ["node-postgres", async () => {
          await pool.query("DROP TABLE IF EXISTS vitehub_leases")
          return drizzleNodePostgres({ client: pool })
        }],
      ] satisfies [string, () => Promise<IdempotencyDatabase>][]
    : [],
]

describe.each(drivers)("createDatabaseLeaseStore() on %s", (_driver, fresh) => {
  it("gives a key to one caller until it releases the lease", async () => {
    const leases = createDatabaseLeaseStore(await fresh())

    const [error, lease] = await leases.acquire("sync:stripe-payouts", { ttl: "30s", owner: "web-1" })
    expect(error).toBeUndefined()
    expect(lease).toMatchObject({ key: "sync:stripe-payouts", owner: "web-1" })
    expect(lease!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 25_000)

    expect(await leases.acquire("sync:stripe-payouts", { ttl: "30s", owner: "web-2" })).toEqual([undefined, null])
    expect(await leases.get("sync:stripe-payouts")).toEqual([undefined, { key: "sync:stripe-payouts", id: lease!.id, owner: "web-1", expiresAt: lease!.expiresAt }])

    expect(await lease!.renew({ ttl: "60s" })).toEqual([undefined, true])
    expect(lease!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 55_000)
    expect(await lease!.release()).toEqual([undefined, true])
    expect(await leases.get("sync:stripe-payouts")).toEqual([undefined, null])

    const [, next] = await leases.acquire("sync:stripe-payouts", { ttl: "30s" })
    expect(next).not.toBeNull()
    expect(await lease!.renew()).toEqual([undefined, false])
    expect(await lease!.release()).toEqual([undefined, false])
  })

  it("gives an expired lease to the next caller", async () => {
    const leases = createDatabaseLeaseStore(await fresh())

    const [, first] = await leases.acquire("leader", { ttl: "0.05s" })
    await new Promise(resolve => setTimeout(resolve, 100))
    const [, second] = await leases.acquire("leader", { ttl: "30s" })

    expect(second).not.toBeNull()
    expect(second!.id).not.toBe(first!.id)
    expect(await first!.renew()).toEqual([undefined, false])
  })

  it("gives one of many callers that race for a key the lease", async () => {
    const db = await fresh()
    const results = await Promise.all(Array.from({ length: 8 }, () => createDatabaseLeaseStore(db).acquire("report:daily", { ttl: "30s" })))

    expect(results.filter(([, lease]) => lease).length).toBe(1)
    expect(results.every(([error]) => error === undefined)).toBe(true)
  })
})

it("returns RUNTIME_LEASE_FAILED with the Database error as the cause", async () => {
  const client = createClient({ url: ":memory:" })
  const leases = createDatabaseLeaseStore(drizzleLibsql({ client }))
  client.close()

  const [error] = await leases.acquire("sync:stripe-payouts", { ttl: "30s" })

  expect(error).toMatchObject({ code: "RUNTIME_LEASE_FAILED", cause: expect.any(Error) })
})

it("returns RUNTIME_LEASE_FAILED when a D1 binding is not active, and reads the Database again on the next call", async () => {
  let binding: object | undefined
  const missing = new Error("Database \"default\" needs a D1 binding.")
  const db = new Proxy({}, {
    get(_, property) {
      if (!binding) throw missing
      return Reflect.get(drizzleD1(binding as never), property)
    },
  })
  const leases = createDatabaseLeaseStore(db as IdempotencyDatabase)

  expect(await leases.acquire("sync:stripe-payouts", { ttl: "30s" })).toEqual([expect.objectContaining({ code: "RUNTIME_LEASE_FAILED", cause: missing }), undefined])
  expect(await leases.get("sync:stripe-payouts")).toEqual([expect.objectContaining({ code: "RUNTIME_LEASE_FAILED", cause: missing }), undefined])

  binding = createD1()
  expect(await leases.acquire("sync:stripe-payouts", { ttl: "30s" })).toEqual([undefined, expect.anything()])
})

it("warns that leases in a local libSQL file are for one process only", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const root = await mkdtemp(join(tmpdir(), "vitehub-leases-"))
  const client = createClient({ url: `file:${join(root, "app.sqlite")}` })
  try {
    vi.resetModules()
    const { createDatabaseLeaseStore: fresh } = await import("../src/runtime/leases.ts")
    await fresh(drizzleLibsql({ client })).get("leader")
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("local libSQL file"))
  }
  finally {
    client.close()
    await rm(root, { force: true, recursive: true })
  }
})

describe("useLeases()", () => {
  it("keeps the leases in the default Database of the app", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-leases-"))
    const mode = enableViteHubTestMode({ root })
    try {
      const { db, useLeases } = await import("../src/index.ts")

      expect(useLeases()).toBe(useLeases())
      const [, lease] = await useLeases().acquire("sync:github-issues", { ttl: "30s", owner: "web-1" })
      expect(lease).not.toBeNull()
      expect(await db.all(sql`SELECT "key", owner FROM vitehub_leases`)).toEqual([{ key: "sync:github-issues", owner: "web-1" }])

      await mode.reset()
      expect(await useLeases().get("sync:github-issues")).toEqual([undefined, null])
      expect((await useLeases().acquire("sync:github-issues", { ttl: "30s" }))[1]).not.toBeNull()
      expect(() => useLeases({ database: "analytics" })).toThrow(expect.objectContaining({ code: "DATABASE_NOT_FOUND" }))
    }
    finally {
      await mode.reset()
      Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
      await rm(root, { force: true, recursive: true })
    }
  })
})
