import { asc, eq, inArray, sql } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { inspectCapabilities } from "../../../runtime/src/capabilities.ts"
import { readDatabaseCapabilities } from "../../src/runtime/capabilities.ts"
import { chunkParameters } from "../../src/runtime/chunk-parameters.ts"
import { isDatabaseTransaction } from "../../src/runtime/transaction.ts"
import { postgresSchema, sqliteSchema } from "./host.ts"

import type { DatabaseConformanceHost, PostgresConformanceDatabase, SqliteConformanceDatabase } from "./host.ts"

const TEST_TIMEOUT = 30_000

interface Note {
  id: number
  title: string
}

interface NotesKit {
  reset: () => Promise<void>
  insert: (note: Note) => Promise<void>
  titles: () => Promise<string[]>
  rename: (note: Note) => Promise<void>
  remove: (id: number) => Promise<void>
  batch: (notes: Note[]) => Promise<unknown[]>
  selectIds: (ids: number[]) => Promise<number[]>
  selectIdsInChunks: (ids: number[]) => Promise<number[]>
  insertInChunks: (notes: Note[]) => Promise<void>
  batchRead: (note: Note) => Promise<readonly [Note[], Note[], number]>
  transaction: (run: (insert: (note: Note) => Promise<void>) => Promise<void>) => Promise<void>
  parameter: (index: number) => string
  query: (text: string, params: unknown[]) => Promise<Record<string, unknown>[]>
  inTransaction: <T>(run: (tx: QueryTransaction) => Promise<T>) => Promise<T>
  root: object
}

interface QueryTransaction {
  $query: (text: string, params?: readonly unknown[]) => Promise<Record<string, unknown>[]>
  transaction: <T>(run: (tx: QueryTransaction) => Promise<T>) => Promise<T>
}

function sqliteKit(db: SqliteConformanceDatabase): NotesKit {
  const { notes } = sqliteSchema
  return {
    async reset() {
      await db.run(sql`create table if not exists vitehub_conformance_notes (id integer primary key, title text not null)`)
      await db.delete(notes)
    },
    async insert(note) { await db.insert(notes).values(note) },
    async titles() { return (await db.select().from(notes).orderBy(asc(notes.id))).map(row => row.title) },
    async rename(note) { await db.update(notes).set({ title: note.title }).where(eq(notes.id, note.id)) },
    async remove(id) { await db.delete(notes).where(eq(notes.id, id)) },
    async batch(rows) { return await db.batch(rows.map(row => db.insert(notes).values(row))) },
    async batchRead(note) {
      const [inserted, rows, found] = await db.batch([db.insert(notes).values(note).returning(), db.select().from(notes), db.query.notes.findMany()])
      return [inserted, rows, found.length] as const
    },
    async selectIds(ids) { return (await db.select({ id: notes.id }).from(notes).where(inArray(notes.id, ids)).orderBy(asc(notes.id))).map(row => row.id) },
    async selectIdsInChunks(ids) {
      const found: number[] = []
      for (const chunk of chunkParameters(ids)) found.push(...(await db.select({ id: notes.id }).from(notes).where(inArray(notes.id, chunk))).map(row => row.id))
      return found.sort((a, b) => a - b)
    },
    async insertInChunks(rows) {
      const [first, ...rest] = chunkParameters(rows, { per: notes }).map(chunk => db.insert(notes).values(chunk))
      if (first) await db.batch([first, ...rest])
    },
    async transaction(run) { await db.transaction(async tx => await run(async note => void await tx.insert(notes).values(note))) },
    parameter: () => "?",
    query: async (text, params) => await db.$query(text, params),
    inTransaction: async run => await db.transaction(async tx => await run(tx)),
    root: db,
  }
}

function postgresKit(db: PostgresConformanceDatabase): NotesKit {
  const { notes } = postgresSchema
  return {
    async reset() {
      await db.execute(sql`create table if not exists vitehub_conformance_notes (id integer primary key, title text not null)`)
      await db.delete(notes)
    },
    async insert(note) { await db.insert(notes).values(note) },
    async titles() { return (await db.select().from(notes).orderBy(asc(notes.id))).map(row => row.title) },
    async rename(note) { await db.update(notes).set({ title: note.title }).where(eq(notes.id, note.id)) },
    async remove(id) { await db.delete(notes).where(eq(notes.id, id)) },
    async batch(rows) { return await db.batch(rows.map(row => db.insert(notes).values(row))) },
    async batchRead(note) {
      const [inserted, rows, found] = await db.batch([db.insert(notes).values(note).returning(), db.select().from(notes), db.query.notes.findMany()])
      return [inserted, rows, found.length] as const
    },
    async selectIds(ids) { return (await db.select({ id: notes.id }).from(notes).where(inArray(notes.id, ids)).orderBy(asc(notes.id))).map(row => row.id) },
    async selectIdsInChunks(ids) {
      const found: number[] = []
      for (const chunk of chunkParameters(ids)) found.push(...(await db.select({ id: notes.id }).from(notes).where(inArray(notes.id, chunk))).map(row => row.id))
      return found.sort((a, b) => a - b)
    },
    async insertInChunks(rows) {
      const [first, ...rest] = chunkParameters(rows, { per: notes }).map(chunk => db.insert(notes).values(chunk))
      if (first) await db.batch([first, ...rest])
    },
    async transaction(run) { await db.transaction(async tx => await run(async note => void await tx.insert(notes).values(note))) },
    parameter: index => `$${index}`,
    query: async (text, params) => await db.$query(text, params),
    inTransaction: async run => await db.transaction(async tx => await run(tx)),
    root: db,
  }
}

async function settle(run: () => Promise<unknown>): Promise<readonly [unknown, unknown]> {
  try {
    return [undefined, await run()]
  }
  catch (error) {
    return [error, undefined]
  }
}

export function defineDatabaseConformanceSuite(host: DatabaseConformanceHost): void {
  const kit = host.dialect === "sqlite" ? sqliteKit(host.db) : postgresKit(host.db)

  describe(`database conformance: ${host.name}`, () => {
    beforeAll(async () => {
      await host.setup()
    }, TEST_TIMEOUT)
    afterAll(async () => {
      await host.teardown()
    })
    beforeEach(async () => {
      await kit.reset()
    }, TEST_TIMEOUT)

    defineCapabilityConformance({
      capabilities: host.capabilities,
      facts: ["replicas"],
      operations: {
        batch: async () => await settle(async () => await kit.batch([{ id: 900, title: "flag" }])),
        transaction: async () => await settle(async () => await kit.transaction(async insert => await insert({ id: 901, title: "flag" }))),
      },
      primitive: "DATABASE",
    })

    it("reports the capabilities of its driver", () => {
      const capabilities = readDatabaseCapabilities(host.db)
      expect(capabilities).toEqual(host.capabilities)
      expect(inspectCapabilities(capabilities)?.driver).toBe(inspectCapabilities(host.capabilities)?.driver)
    })

    it("inserts, selects, updates and deletes rows", async () => {
      await kit.insert({ id: 1, title: "first" })
      await kit.insert({ id: 2, title: "second" })
      expect(await kit.titles()).toEqual(["first", "second"])
      await kit.rename({ id: 1, title: "renamed" })
      await kit.remove(2)
      expect(await kit.titles()).toEqual(["renamed"])
    }, TEST_TIMEOUT)

    it("runs db.batch() in order and returns one result for each query", async () => {
      const results = await kit.batch([{ id: 1, title: "first" }, { id: 2, title: "second" }])
      expect(results).toHaveLength(2)
      expect(await kit.titles()).toEqual(["first", "second"])
      expect(await kit.batch([])).toEqual([])
    }, TEST_TIMEOUT)

    it("returns the rows of each query of db.batch(), and each query sees the writes before it", async () => {
      expect(await kit.batchRead({ id: 1, title: "first" })).toEqual([[{ id: 1, title: "first" }], [{ id: 1, title: "first" }], 1])
    }, TEST_TIMEOUT)

    it("rolls back the whole db.batch() when one query fails", async () => {
      await expect(kit.batch([{ id: 1, title: "first" }, { id: 1, title: "duplicate" }])).rejects.toThrow()
      expect(await kit.titles()).toEqual([])
    }, TEST_TIMEOUT)

    it("selects with a long inArray() in chunks, and a single statement above the D1 limit gets a named error", async () => {
      const notes = Array.from({ length: 500 }, (_, index) => ({ id: index + 1, title: `note ${index + 1}` }))
      await kit.insertInChunks(notes)
      expect(await kit.titles()).toHaveLength(500)
      const ids = notes.map(note => note.id)
      expect(await kit.selectIdsInChunks(ids)).toEqual(ids)
      if (host.name === "d1") await expect(kit.selectIds(ids)).rejects.toMatchObject({ cause: { code: "DATABASE_D1_TOO_MANY_PARAMETERS", why: "The query binds 500 parameters. Cloudflare D1 accepts at most 100 bound parameters per query." } })
      else expect(await kit.selectIds(ids)).toEqual(ids)
    }, TEST_TIMEOUT)

    it("rolls back every chunk of a bulk insert when one chunk fails", async () => {
      await kit.insert({ id: 450, title: "taken" })
      await expect(kit.insertInChunks(Array.from({ length: 500 }, (_, index) => ({ id: index + 1, title: `note ${index + 1}` })))).rejects.toThrow()
      expect(await kit.titles()).toEqual(["taken"])
    }, TEST_TIMEOUT)

    it.runIf(host.capabilities.transaction)("commits db.transaction() when the callback resolves", async () => {
      await kit.transaction(async (insert) => {
        await insert({ id: 1, title: "first" })
        await insert({ id: 2, title: "second" })
      })
      expect(await kit.titles()).toEqual(["first", "second"])
    }, TEST_TIMEOUT)

    it.runIf(host.capabilities.transaction)("rolls back db.transaction() when the callback throws", async () => {
      await expect(kit.transaction(async (insert) => {
        await insert({ id: 1, title: "first" })
        throw new Error("stop")
      })).rejects.toThrow("stop")
      expect(await kit.titles()).toEqual([])
    }, TEST_TIMEOUT)

    it("runs db.$query() with the positional parameters of the dialect and returns rows as objects", async () => {
      const p = kit.parameter
      expect(await kit.query(`insert into vitehub_conformance_notes (id, title) values (${p(1)}, ${p(2)}), (${p(3)}, ${p(4)}) returning id, title`, [1, "first", 2, "second"]))
        .toEqual([{ id: 1, title: "first" }, { id: 2, title: "second" }])
      expect(await kit.query(`select title from vitehub_conformance_notes where id = ${p(1)}`, [2])).toEqual([{ title: "second" }])
      expect(await kit.query(`update vitehub_conformance_notes set title = ${p(1)} where id = ${p(2)}`, ["renamed", 1])).toEqual([])
      expect(await kit.titles()).toEqual(["renamed", "second"])
      expect(isDatabaseTransaction(kit.root)).toBe(false)
    }, TEST_TIMEOUT)

    it.runIf(host.capabilities.transaction)("runs tx.$query() in db.transaction() and its savepoints, and rolls it back with the transaction", async () => {
      const p = kit.parameter
      const insert = `insert into vitehub_conformance_notes (id, title) values (${p(1)}, ${p(2)})`
      await expect(kit.inTransaction(async (tx) => {
        await tx.$query(insert, [1, "lost"])
        throw new Error("stop")
      })).rejects.toThrow("stop")
      expect(await kit.titles()).toEqual([])

      const kept = await kit.inTransaction(async (tx) => {
        expect(isDatabaseTransaction(tx, host.dialect)).toBe(true)
        expect(isDatabaseTransaction(tx, host.dialect === "sqlite" ? "postgresql" : "sqlite")).toBe(false)
        await tx.$query(insert, [1, "first"])
        await tx.transaction(async nested => await nested.$query(insert, [2, "second"]))
        await expect(tx.transaction(async (nested) => {
          await nested.$query(insert, [3, "lost"])
          throw new Error("stop")
        })).rejects.toThrow("stop")
        return tx
      })
      expect(await kit.titles()).toEqual(["first", "second"])
      await expect(kept.$query("select 1 as one", [])).rejects.toMatchObject({ code: "DATABASE_TRANSACTION_ENDED" })
    }, TEST_TIMEOUT)

    it.runIf(host.dialect === "sqlite" && host.capabilities.transaction)("does not retry a SQLite transaction on a Postgres error from its callback", async () => {
      const failure = Object.assign(new Error("could not serialize access"), { code: "40001" })
      let attempts = 0
      await expect(kit.inTransaction(async () => {
        attempts++
        throw failure
      })).rejects.toBe(failure)
      expect(attempts).toBe(1)
    }, TEST_TIMEOUT)

    it.runIf(!host.capabilities.transaction)("rejects db.transaction() with DATABASE_OPERATION_UNSUPPORTED before the callback runs", async () => {
      let ran = false
      const [error] = await settle(async () => await kit.transaction(async () => {
        ran = true
      }))
      expect(error).toMatchObject({ code: "DATABASE_OPERATION_UNSUPPORTED", data: { operation: "transaction" } })
      expect(ran).toBe(false)
    }, TEST_TIMEOUT)
  })
}
