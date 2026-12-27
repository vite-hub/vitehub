import { VITEHUB_DEPLOYMENT_HOST } from "@vite-hub/internal/build/vite"
import { join } from "node:path"
import { runInNewContext } from "node:vm"

import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { defineRelations, inArray, sql } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expect, it, vi } from "vitest"

import { d1DatabaseCapabilities, readDatabaseCapabilities } from "../src/runtime/capabilities.ts"
import { createCloudflareD1HttpResolver } from "../src/runtime/d1-http.ts"
import { assertD1Statement, checkD1Limits } from "../src/runtime/d1-limits.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { localLibsql } from "../src/runtime/local-client.ts"
import { hubDatabase } from "../src/vite.ts"
import { tempDir, vitestTmpDir, writeProjectFile } from "./support/temp.ts"

import type { BatchItem } from "drizzle-orm/batch"
import type { RuntimeDrizzleDatabaseConfig } from "../src/types.ts"

const schema = {
  notes: sqliteTable("notes", {
    id: integer("id").primaryKey(),
    title: text("title").notNull(),
  }),
}

const ids = (count: number) => Array.from({ length: count }, (_, index) => index + 1)

function localDb(config: Partial<RuntimeDrizzleDatabaseConfig>) {
  return createDrizzleSqliteAdapter({ connection: { url: ":memory:" }, name: "default", ...config }, defineRelations(schema), {
    libsql: localLibsql,
    missingConnection: "a Cloudflare D1 binding or `connection.url`",
    requireRemoteUrl: false,
  })
}

async function rejection(query: PromiseLike<unknown>): Promise<unknown> {
  try {
    await query
  }
  catch (error) {
    return error instanceof Error && error.cause ? error.cause : error
  }
  throw new Error("The query did not reject.")
}

describe("D1 limits on local SQLite in a dev server for Cloudflare", () => {
  it("rejects more than 100 bound parameters with the D1 code", async () => {
    const db = localDb({ cloudflare: { binding: "DB" }, localLimits: "d1" })
    await db.run(sql`create table notes (id integer primary key, title text not null)`)

    await expect(db.select().from(schema.notes).where(inArray(schema.notes.id, ids(100)))).resolves.toEqual([])
    expect(await rejection(db.select().from(schema.notes).where(inArray(schema.notes.id, ids(101))))).toMatchObject({
      code: "DATABASE_D1_TOO_MANY_PARAMETERS",
      docs: "https://vitehub.dev/docs/database/diagnostics/database_d1_too_many_parameters",
      why: "The query binds 101 parameters. Cloudflare D1 accepts at most 100 bound parameters per query.",
    })
  })

  it("rejects an SQL statement above 100,000 bytes and a value above 2,000,000 bytes", async () => {
    const db = localDb({ cloudflare: { binding: "DB" }, localLimits: "d1" })
    await db.run(sql`create table notes (id integer primary key, title text not null)`)

    expect(await rejection(db.run(sql.raw(`select 1 /* ${"x".repeat(100_000)} */`)))).toMatchObject({ code: "DATABASE_D1_STATEMENT_TOO_LONG" })
    expect(await rejection(db.insert(schema.notes).values({ id: 1, title: "x".repeat(2_000_001) }))).toMatchObject({
      code: "DATABASE_D1_VALUE_TOO_LARGE",
      why: "A bound value is 2000001 bytes. Cloudflare D1 accepts strings and BLOBs of at most 2000000 bytes.",
    })
    await expect(db.insert(schema.notes).values({ id: 2, title: "x".repeat(2_000_000) })).resolves.toBeDefined()
  })

  it("checks batches, and rejects a transaction as D1 does", async () => {
    const db = localDb({ cloudflare: { binding: "DB" }, localLimits: "d1" })
    await db.run(sql`create table notes (id integer primary key, title text not null)`)

    expect(await rejection(db.batch([db.select().from(schema.notes).where(inArray(schema.notes.id, ids(101)))]))).toMatchObject({ code: "DATABASE_D1_TOO_MANY_PARAMETERS" })
    expect(readDatabaseCapabilities(db)).toBe(d1DatabaseCapabilities)
    const run = vi.fn()
    await expect(db.transaction(run)).rejects.toMatchObject({ code: "DATABASE_OPERATION_UNSUPPORTED", data: { driver: "d1", operation: "transaction" } })
    expect(run).not.toHaveBeenCalled()
  })

  it("keeps SQLite limits without a Cloudflare target or without D1", async () => {
    for (const config of [{ cloudflare: { binding: "DB" } }, { localLimits: "d1" as const }]) {
      const db = localDb(config)
      await db.run(sql`create table notes (id integer primary key, title text not null)`)
      await expect(db.select().from(schema.notes).where(inArray(schema.notes.id, ids(101)))).resolves.toEqual([])
    }
  })
})

describe("D1 value size", () => {
  it("measures BLOBs from any realm and typed array views by their bytes", () => {
    const foreign = runInNewContext("({ buffer: n => new ArrayBuffer(n), view: n => new Uint8Array(new ArrayBuffer(n + 7), 7) })")
    const blobs: Array<(bytes: number) => unknown> = [
      bytes => new ArrayBuffer(bytes),
      foreign.buffer,
      foreign.view,
      bytes => new DataView(new ArrayBuffer(bytes + 3), 3),
    ]
    for (const blob of blobs) {
      expect(() => assertD1Statement("SELECT ?", [blob(2_000_000)])).not.toThrow()
      expect(() => assertD1Statement("SELECT ?", [blob(2_000_001)])).toThrow(expect.objectContaining({
        code: "DATABASE_D1_VALUE_TOO_LARGE",
        why: "A bound value is 2000001 bytes. Cloudflare D1 accepts strings and BLOBs of at most 2000000 bytes.",
      }))
    }
    expect(() => assertD1Statement("SELECT ?, ?, ?, ?", { a: 1, b: null, c: true, d: { byteLength: 3_000_000 } })).not.toThrow()
  })
})

describe("D1 limits on a D1 binding", () => {
  it("rejects more than 100 bound parameters before the binding runs the query", async () => {
    const prepared: string[] = []
    const statement = {
      all: async () => ({ results: [] }),
      bind: () => statement,
      raw: async () => [],
      run: async () => ({}),
    }
    const binding = { batch: async () => [], prepare: (query: string) => { prepared.push(query); return statement } }
    const db = createDrizzleSqliteAdapter({ cloudflare: { binding: "DB" }, name: "default" }, defineRelations(schema), { missingConnection: "a D1 binding", requireRemoteUrl: true })

    const error = await runWithActiveCloudflareEnv({ DB: binding }, () => rejection(db.select().from(schema.notes).where(inArray(schema.notes.id, ids(101)))))

    expect(error).toMatchObject({ code: "DATABASE_D1_TOO_MANY_PARAMETERS" })
    await expect(runWithActiveCloudflareEnv({ DB: binding }, () => db.select().from(schema.notes).where(inArray(schema.notes.id, ids(100))))).resolves.toEqual([])
  })

  it("resolves an empty batch without the binding, which rejects it", async () => {
    const statement = { all: async () => ({ results: [] }), bind: () => statement, raw: async () => [], run: async () => ({}) }
    const batch = vi.fn(async (statements: unknown[]) => {
      if (!statements.length) throw new Error("D1_ERROR: No SQL statements detected.")
      return statements.map(() => ({ results: [] }))
    })
    const binding = { batch, prepare: () => statement }
    const db = createDrizzleSqliteAdapter({ cloudflare: { binding: "DB" }, name: "default" }, defineRelations(schema), { missingConnection: "a D1 binding", requireRemoteUrl: true })
    const deleteNotes = (count: number) => runWithActiveCloudflareEnv({ DB: binding }, () => {
      const writes: BatchItem<"sqlite">[] = []
      for (let index = 0; index < count; index++) writes.push(db.delete(schema.notes))
      return db.batch(writes)
    })

    await expect(deleteNotes(0)).resolves.toEqual([])
    expect(batch).not.toHaveBeenCalled()
    await expect(deleteNotes(1)).resolves.toHaveLength(1)
    expect(batch).toHaveBeenCalledTimes(1)
  })

  it("unwraps unbound prepared statements in batch() while enforcing parameter limits", async () => {
    class NativeStatement {
      constructor(readonly query: string, readonly params: unknown[] = []) {}
      bind(...params: unknown[]) { return new NativeStatement(this.query, params) }
      async all() { return { results: [] } }
      async raw() { return [] }
      async run() { return {} }
      async first() { return null }
    }
    const received: unknown[] = []
    const checked = checkD1Limits({
      prepare: (query: string) => new NativeStatement(query),
      batch: async (statements: readonly unknown[]) => {
        received.push(...statements)
        return statements.map(() => ({ results: [] }))
      },
    })

    const unbound = checked.prepare("DELETE FROM notes")
    const bound = checked.prepare("SELECT ?").bind(1)
    await checked.batch([unbound, bound])
    expect(received.every(item => item instanceof NativeStatement)).toBe(true)
    expect(() => checked.prepare("SELECT ?").bind(...ids(101))).toThrow(expect.objectContaining({
      code: "DATABASE_D1_TOO_MANY_PARAMETERS",
    }))
  })
})

describe("D1 limits on D1 HTTP", () => {
  it("rejects more than 100 bound parameters before the request", async () => {
    const request = vi.fn(async () => Response.json({ success: true, result: [{ success: true, results: { rows: [] } }] }))
    const getDatabase = createCloudflareD1HttpResolver({
      cloudflare: { databaseId: "notes-id", http: { authToken: "token", url: "https://d1.example.com/raw" } },
      name: "default",
    }, defineRelations(schema), request)

    expect(await rejection(getDatabase().select().from(schema.notes).where(inArray(schema.notes.id, ids(101))))).toMatchObject({ code: "DATABASE_D1_TOO_MANY_PARAMETERS" })
    expect(request).not.toHaveBeenCalled()
    await expect(getDatabase().select().from(schema.notes).where(inArray(schema.notes.id, ids(100)))).resolves.toEqual([])
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("resolves an empty batch without a request", async () => {
    const request = vi.fn(async () => Response.json({ success: false }))
    const getDatabase = createCloudflareD1HttpResolver({
      cloudflare: { databaseId: "notes-id", http: { authToken: "token", url: "https://d1.example.com/raw" } },
      name: "default",
    }, defineRelations(schema), request)

    await expect(getDatabase().batch([])).resolves.toEqual([])
    expect(request).not.toHaveBeenCalled()
  })
})

describe("the Vite databases module", () => {
  async function databasesModule(config: Record<string, unknown>): Promise<string | undefined> {
    const root = await tempDir("d1-limits-", vitestTmpDir)
    await writeProjectFile(join(root, "server/databases/default.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      "import { sqliteTable, text } from 'drizzle-orm/sqlite-core'",
      "export default defineDatabase({ schema: { notes: sqliteTable('notes', { title: text('title') }) } })",
    ])
    const plugin = hubDatabase({ driver: "cloudflare" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root, ...config })
    const resolveId = (plugin.resolveId as { handler: (id: string) => string | undefined }).handler
    const load = (plugin.load as { handler: (id: string) => string | undefined }).handler
    return load(resolveId("#vitehub/database/databases")!)
  }

  it("asks local SQLite for the D1 limits only in a dev server for Cloudflare", async () => {
    expect(await databasesModule({ command: "serve", [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })).toContain('localLimits: "d1"')
    expect(await databasesModule({ command: "serve", nitro: { preset: "cloudflare-module" } })).toContain('localLimits: "d1"')
    expect(await databasesModule({ command: "serve", [VITEHUB_DEPLOYMENT_HOST]: "node" })).not.toContain("localLimits")
    expect(await databasesModule({ command: "build", [VITEHUB_DEPLOYMENT_HOST]: "cloudflare" })).not.toContain("localLimits")
  })
})
