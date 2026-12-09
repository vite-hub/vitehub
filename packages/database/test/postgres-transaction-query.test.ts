import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

import { defineRelations } from "drizzle-orm"
import { pgTable, serial, text } from "drizzle-orm/pg-core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createDrizzlePostgresDatabase } from "../src/runtime/drizzle-postgres.ts"
import { withDevPglite } from "../src/runtime/pglite.ts"
import { createNodePostgresDatabase } from "../src/runtime/node-postgres.ts"
import { createPostgresDatabase } from "../src/runtime/postgres.ts"
import { closePostgresClients, createDriverPostgresDatabase } from "../src/runtime/postgres-database.ts"
import { trackPostgresTransactionScopes } from "../src/runtime/postgres-transaction.ts"
import { runWithDatabaseRequestStats } from "../src/runtime/request-stats.ts"

import type { PGlite } from "@electric-sql/pglite"
import type { PostgresTransactionQueryOptions } from "../src/runtime/postgres-transaction.ts"

const notes = pgTable("notes", { id: serial("id").primaryKey(), title: text("title").notNull() })
const roots: string[] = []
const url = process.env.VITEHUB_TEST_POSTGRES_URL

afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true })
})

function fakeDatabase(client: object, options?: PostgresTransactionQueryOptions) {
  const database = {
    transaction: async <T>(callback: (tx: object) => Promise<T>) => callback({ _: { session: { client } }, rollback: () => { throw new Error("rollback") } }),
  }
  trackPostgresTransactionScopes(database, options)
  return database
}

describe("tx.$query", () => {
  it("runs positional SQL on a PGlite transaction and rolls it back with the transaction", async () => {
    const root = await mkdtemp(join(import.meta.dirname, ".transaction-query-"))
    roots.push(root)
    vi.spyOn(console, "info").mockImplementation(() => {})
    const db = withDevPglite(createPostgresDatabase)({ dialect: "postgresql", name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, "pglite"),
      migrationsDir: join(root, "migrations"),
    })
    await (db.$client as PGlite).exec("create table notes (id serial primary key, title text not null)")

    const rows = await db.transaction(async tx => tx.$query("insert into notes (title) values ($1), ($2) returning title", ["a", "b"]))
    expect(rows).toEqual([{ title: "a" }, { title: "b" }])

    await expect(db.transaction(async (tx) => {
      await tx.$query("insert into notes (title) values ($1)", ["lost"])
      throw new Error("abort")
    })).rejects.toThrow("abort")
    expect(await db.transaction(async tx => tx.$query("select count(*)::int as count from notes", []))).toEqual([{ count: 2 }])
    expect(await db.transaction(async tx => tx.query.notes.findMany())).toHaveLength(2)

    await (db.$client as PGlite).close()
  }, 60_000)

  it("uses the extended protocol of node-postgres even without parameters", async () => {
    const query = vi.fn(async () => ({ rows: [{ one: 1 }, "skipped"] }))
    const database = fakeDatabase({ query }, { queryMode: "extended" })
    expect(await database.transaction(async tx => Reflect.get(tx, "$query")("select 1 as one"))).toEqual([{ one: 1 }])
    expect(query).toHaveBeenCalledExactlyOnceWith({ text: "select 1 as one", values: [], queryMode: "extended" })
  })

  it("calls `unsafe` of postgres.js and returns the rows", async () => {
    const unsafe = vi.fn(async () => [{ one: 1 }])
    const database = fakeDatabase(Object.assign(() => {}, { unsafe }))
    expect(await database.transaction(async tx => Reflect.get(tx, "$query")("select 1 as one"))).toEqual([{ one: 1 }])
    expect(unsafe).toHaveBeenCalledExactlyOnceWith("select 1 as one", [], { simple: false })
  })

  it("rejects a driver client that has no query function", async () => {
    const database = fakeDatabase({})
    await expect(database.transaction(async tx => Reflect.get(tx, "$query")("select 1", []))).rejects.toMatchObject({ code: "DATABASE_TRANSACTION_QUERY_UNSUPPORTED" })
  })

  it("rejects a query after the transaction callback ended", async () => {
    const database = fakeDatabase({ query: async () => ({ rows: [] }) })
    const retained = await database.transaction(async tx => tx)
    await expect(Reflect.get(retained, "$query")("select 1", [])).rejects.toMatchObject({ code: "DATABASE_TRANSACTION_ENDED" })
  })
})

describe("db.$query", () => {
  it("runs one positional statement on PGlite outside a transaction", async () => {
    const root = await mkdtemp(join(import.meta.dirname, ".root-query-"))
    roots.push(root)
    vi.spyOn(console, "info").mockImplementation(() => {})
    const db = withDevPglite(createPostgresDatabase)({ dialect: "postgresql", name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" }, {
      dataDir: join(root, "pglite"),
      migrationsDir: join(root, "migrations"),
    })
    await (db.$client as PGlite).exec("create table notes (id serial primary key, title text not null)")

    expect(await db.$query("insert into notes (title) values ($1), ($2) returning title", ["a", "b"])).toEqual([{ title: "a" }, { title: "b" }])
    expect(await db.$query("select count(*)::int as count from notes")).toEqual([{ count: 2 }])
    expect(await db.query.notes.findMany()).toHaveLength(2)

    await (db.$client as PGlite).close()
  }, 60_000)

  it("runs on the primary client of a driver, with its query options", async () => {
    const query = vi.fn(async () => ({ rows: [{ one: 1 }] }))
    const set = vi.fn()
    const db = createDriverPostgresDatabase(() => ({ db: Object.assign(Object.create(null), { $client: { query } }), end: () => {}, transactionQueryOptions: { mode: "object" } }), {
      connection: { url: "postgres://primary.test/app" },
      dialect: "postgresql",
      name: "default",
      relations: defineRelations({ notes }),
      schema: { notes },
    }, { binding: "HYPERDRIVE" })
    try {
      expect(await runWithDatabaseRequestStats({ req: { context: { log: { set, warn: vi.fn(), error: vi.fn() } } } }, () => db.$query("select $1::int as one", [1]))).toEqual([{ one: 1 }])
      expect(query).toHaveBeenCalledExactlyOnceWith("select $1::int as one", [1], { mode: "object" })
      expect(set).toHaveBeenCalledExactlyOnceWith({ database: { calls: 1, maxConcurrent: 1, ms: expect.any(Number) } })
    }
    finally {
      await closePostgresClients()
    }
  })
})

describe.skipIf(!url).each([
  ["postgres-js", createPostgresDatabase],
  ["node-postgres", createNodePostgresDatabase],
  ["drizzle-postgres", createDrizzlePostgresDatabase],
] as const)("tx.$query on a Postgres server with %s", (driver, createDatabase) => {
  it("binds positional parameters, returns rows, and rolls back with the transaction", async () => {
    const definition = { connection: { url: url! }, dialect: "postgresql" as const, driver, name: "default", relations: defineRelations({ notes }), schema: { notes } }
    const db = createDatabase(definition, { binding: "HYPERDRIVE" })
    try {
      await db.execute("drop table if exists transaction_query_notes")
      await db.execute("create table transaction_query_notes (id serial primary key, title text not null)")
      expect(await db.transaction(async tx => tx.$query("insert into transaction_query_notes (title) values ($1), ($2) returning title", ["a", "b"]))).toEqual([{ title: "a" }, { title: "b" }])
      await expect(db.transaction(async (tx) => {
        await tx.$query("insert into transaction_query_notes (title) values ($1)", ["lost"])
        const nestedRows = await tx.transaction(async nested => nested.$query("insert into transaction_query_notes (title) values ($1) returning title", ["nested"]))
        expect(nestedRows).toEqual([{ title: "nested" }])
        throw new Error("abort")
      })).rejects.toThrow("abort")
      expect(await db.transaction(async tx => tx.$query("select count(*)::int as count from transaction_query_notes", []))).toEqual([{ count: 2 }])
      const retained = await db.transaction(async tx => tx)
      await expect(retained.$query("select 1", [])).rejects.toMatchObject({ code: "DATABASE_TRANSACTION_ENDED" })
      expect(await db.$query("select title from transaction_query_notes where title = $1", ["a"])).toEqual([{ title: "a" }])
      await expect(db.$query("insert into transaction_query_notes (title) values ('lost'); select 1")).rejects.toMatchObject({ code: "42601" })
      expect(await db.$query("select count(*)::int as count from transaction_query_notes")).toEqual([{ count: 2 }])
      await expect(db.transaction(tx => tx.$query("select 1; select 2"))).rejects.toMatchObject({ code: "42601" })
    }
    finally {
      await db.execute("drop table if exists transaction_query_notes")
      await closePostgresClients()
    }
  })

  it("runs db.$query on the primary when the Definition has read replicas", async () => {
    const db = createDatabase({ connection: { replicas: [url!], url: url! }, dialect: "postgresql", driver, name: "default", relations: defineRelations({ notes }), schema: { notes } }, { binding: "HYPERDRIVE" })
    const set = vi.fn()
    try {
      expect(await runWithDatabaseRequestStats({ req: { context: { log: { set, warn: vi.fn(), error: vi.fn() } } } }, () => db.$query("select $1::text as role", ["primary"]))).toEqual([{ role: "primary" }])
      expect(set).toHaveBeenCalledExactlyOnceWith({ database: { calls: 1, maxConcurrent: 1, ms: expect.any(Number) } })
    }
    finally {
      await closePostgresClients()
    }
  })
})
