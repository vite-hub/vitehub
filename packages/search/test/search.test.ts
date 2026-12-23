import { readFileSync } from "node:fs"

import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { desc, eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { pgTable, text as pgText } from "drizzle-orm/pg-core"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { beforeEach, describe, expect, it } from "vitest"

import { toMigrationSql } from "../../database/src/internal/contributed-migrations.ts"
import { withPostgresBatch } from "../../database/src/runtime/postgres-batch.ts"
import { defineSearch, searchErrors, snippetParts, useSearch } from "../src/index.ts"
import { installSearch, listSearchIndexes, rebuildSearch, testSearch } from "../src/runtime.ts"
import { postgresFoldTable } from "../src/text.ts"

import type { SearchPage, SearchRow } from "../src/index.ts"

const sqliteDrops = sqliteTable("drops", { id: text("id").primaryKey(), owner: text("owner").notNull(), title: text("title").notNull(), body: text("body").notNull() })
const postgresDrops = pgTable("drops", { id: pgText("id").primaryKey(), owner: pgText("owner").notNull(), title: pgText("title").notNull(), body: pgText("body").notNull() })
const dropsTable = "CREATE TABLE drops (id text PRIMARY KEY, owner text NOT NULL, title text NOT NULL, body text NOT NULL)"

function migration(dialect: "sqlite" | "postgresql"): string[] {
  const file = readFileSync(new URL(`../migrations/0001_search.${dialect}.sql`, import.meta.url), "utf8")
  return toMigrationSql(file).split("--> statement-breakpoint").map(part => part.trim()).filter(Boolean)
}

interface Drop { id: string, owner: string, title: string, body: string }

interface Harness {
  db: object
  exec: (statement: string) => Promise<unknown>
  insert: (drop: Drop) => unknown
  find: (query: string, owner: string) => Promise<Array<{ id: string, score: number, snippet: string }>>
  batch: (statements: readonly unknown[]) => Promise<unknown>
  explain: (statement: unknown) => Promise<string>
}

async function sqliteHarness(): Promise<Harness> {
  const client = createClient({ url: ":memory:" })
  for (const statement of [...migration("sqlite"), dropsTable]) await client.execute(statement)
  const db = drizzle({ client })
  return {
    db,
    exec: async statement => await client.execute(statement),
    insert: drop => db.insert(sqliteDrops).values(drop),
    async find(query, owner) {
      const match = useSearch("drops").match(query)
      return await db.select({ id: sqliteDrops.id, score: match.score, snippet: match.snippet }).from(sqliteDrops).innerJoin(match, eq(match.id, sqliteDrops.id)).where(eq(sqliteDrops.owner, owner)).orderBy(desc(match.score)).limit(20)
    },
    batch: async statements => await db.batch(statements as [never]),
    async explain(statement) {
      const query = (statement as { toSQL: () => { sql: string, params: unknown[] } }).toSQL()
      const result = await client.execute({ sql: `EXPLAIN QUERY PLAN ${query.sql}`, args: query.params as string[] })
      return result.rows.map(row => String(row.detail)).join("\n")
    },
  }
}

async function postgresHarness(): Promise<Harness> {
  const client = new PGlite()
  for (const statement of [...migration("postgresql"), dropsTable]) await client.exec(statement)
  const db = withPostgresBatch(drizzlePostgres({ client }))
  return {
    db,
    exec: async statement => await client.exec(statement),
    insert: drop => db.insert(postgresDrops).values(drop),
    async find(query, owner) {
      const match = useSearch("drops").match(query)
      return await db.select({ id: postgresDrops.id, score: match.score, snippet: match.snippet }).from(postgresDrops).innerJoin(match, eq(match.id, postgresDrops.id)).where(eq(postgresDrops.owner, owner)).orderBy(desc(match.score)).limit(20)
    },
    batch: async statements => await db.batch(statements as [never]),
    async explain(statement) {
      const query = (statement as { toSQL: () => { sql: string, params: unknown[] } }).toSQL()
      await client.exec("SET enable_seqscan = off")
      const result = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${query.sql}`, query.params)
      await client.exec("RESET enable_seqscan")
      return result.rows.map(row => row["QUERY PLAN"]).join("\n")
    },
  }
}

const drops: Drop[] = [
  { id: "1", owner: "ana", title: "Block editor", body: "La edición del bloque es rápida. C++ and e-mail #42" },
  { id: "2", owner: "bob", title: "Secret block", body: "Private notes about the editor" },
  { id: "3", owner: "ana", title: "Café menu", body: "Ñandú naïve résumé" },
]

let source: Array<SearchRow<readonly ["title", "text"]>> = []
let onPage: (page: SearchPage) => Promise<void> = async () => {}

const dropsIndex = defineSearch({
  fields: ["title", "text"],
  async rows(page) {
    await onPage(page)
    return source.filter(row => page.after === undefined || row.id > page.after).sort((left, right) => left.id.localeCompare(right.id)).slice(0, page.limit)
  },
})

function entry(drop: Drop): SearchRow<readonly ["title", "text"]> {
  return { id: drop.id, title: drop.title, text: drop.body }
}

describe.each([["SQLite", sqliteHarness], ["Postgres", postgresHarness]])("search on %s", (name, createHarness) => {
  let harness: Harness

  beforeEach(async () => {
    harness = await createHarness()
    source = []
    onPage = async () => {}
    installSearch({ indexes: { drops: dropsIndex }, useDatabase: () => harness.db })
    for (const drop of drops) await harness.batch([harness.insert(drop), ...useSearch("drops").put(entry(drop))])
  })

  it("never gives a row that the app's own query excludes", async () => {
    expect((await harness.find("block", "ana")).map(row => row.id)).toEqual(["1"])
    expect((await harness.find("secret", "ana"))).toEqual([])
    expect((await harness.find("secret", "bob")).map(row => row.id)).toEqual(["2"])
  })

  it("matches the last word as the start of a word, and the other words as whole words", async () => {
    expect((await harness.find("block edi", "ana")).map(row => row.id)).toEqual(["1"])
    expect(await harness.find("edi block", "ana")).toEqual([])
    expect(await harness.find("ditor", "ana")).toEqual([])
  })

  it("ignores case and accents in the text and in the query, and keeps the accents in the snippet", async () => {
    expect((await harness.find("EDICION", "ana")).map(row => row.id)).toEqual(["1"])
    expect((await harness.find("cafe", "ana")).map(row => row.id)).toEqual(["3"])
    expect((await harness.find("ñandu", "ana")).map(row => row.id)).toEqual(["3"])
    const [row] = await harness.find("edicion", "ana")
    expect(snippetParts(row!.snippet).filter(part => part.match).map(part => part.text)).toEqual(["edición"])
    expect(snippetParts(row!.snippet).map(part => part.text).join("")).toContain("La edición del bloque es rápida.")
  })

  it("gives no rows for a query without letters or digits, and reads symbols as spaces", async () => {
    expect(await harness.find("", "ana")).toEqual([])
    expect(await harness.find("  !!! ", "ana")).toEqual([])
    expect(await harness.find("\"", "ana")).toEqual([])
    expect(await harness.find("' OR 1=1 --", "ana")).toEqual([])
    expect((await harness.find("#42", "ana")).map(row => row.id)).toEqual(["1"])
    expect((await harness.find("e-mail", "ana")).map(row => row.id)).toEqual(["1"])
    expect(await harness.find("title:block", "ana")).toEqual([])
    expect((await harness.find("c++", "ana")).map(row => row.id).sort()).toEqual(["1", "3"])
  })

  it("gives a higher score to a match in a more important field", async () => {
    const id = "4"
    await harness.batch([harness.insert({ id, owner: "ana", title: "Notes", body: "A short note about the editor" }), ...useSearch("drops").put({ id, title: "Notes", text: "A short note about the editor" })])
    expect((await harness.find("editor", "ana")).map(row => row.id)).toEqual(["1", "4"])
    const rows = await harness.find("editor", "ana")
    expect(rows[0]!.score).toBeGreaterThan(rows[1]!.score)
  })

  it("leaves no index row when a statement of the batch fails", async () => {
    await expect(harness.batch([...useSearch("drops").put({ id: "9", title: "Ghost", text: "ghost row" }), harness.insert(drops[0]!)])).rejects.toThrow()
    expect((await testSearch("drops", "ghost"))[1]).toEqual([])
    await expect(harness.batch([...useSearch("drops").remove("1"), harness.insert(drops[0]!)])).rejects.toThrow()
    expect((await testSearch("drops", "block"))[1]?.map(row => row.id).sort()).toEqual(["1", "2"])
  })

  it("replaces the text of a row, and removes many rows in one call", async () => {
    await harness.batch(useSearch("drops").put({ id: "1", title: "Renamed", text: null }))
    expect((await testSearch("drops", "editor"))[1]?.map(row => row.id)).toEqual(["2"])
    expect((await testSearch("drops", "renamed"))[1]?.map(row => row.id)).toEqual(["1"])
    const ids = Array.from({ length: 250 }, (_, position) => `many-${position}`)
    for (const id of ids) await harness.batch(useSearch("drops").put({ id, title: "Many", text: id }))
    expect((await listSearchIndexes())[1]).toEqual([{ name: "drops", fields: ["title", "text"], entries: 253 }])
    await harness.batch(useSearch("drops").remove([...ids, "1", "1"]))
    expect((await listSearchIndexes())[1]?.[0]?.entries).toBe(2)
  })

  it("writes and removes one row by its key, with no scan of the tables", async () => {
    const plans = await Promise.all([...useSearch("drops").put(entry(drops[0]!)), ...useSearch("drops").remove("1")].map(statement => harness.explain(statement)))
    for (const plan of plans) {
      expect(plan).not.toMatch(/SCAN vitehub_search_rows|SCAN vitehub_search VIRTUAL TABLE INDEX 0:(?!=)|Seq Scan/)
    }
  })

  it("rebuilds without changing a row that a write changed during the rebuild", async () => {
    source = drops.map(entry)
    await harness.batch(useSearch("drops").remove("3"))
    source = source.filter(row => row.id !== "2").concat({ id: "4", title: "Old text", text: "" })
    onPage = async () => {
      onPage = async () => {}
      await harness.batch([...useSearch("drops").put({ id: "4", title: "Newer text", text: "" }), ...useSearch("drops").put({ id: "5", title: "Added during the rebuild", text: "" })])
    }
    expect(await rebuildSearch("drops")).toEqual([undefined, { index: "drops", added: 1, removed: 1, rows: 3 }])
    expect((await testSearch("drops", "newer"))[1]?.map(row => row.id)).toEqual(["4"])
    expect((await testSearch("drops", "old"))[1]).toEqual([])
    expect((await testSearch("drops", "secret"))[1]).toEqual([])
    expect((await testSearch("drops", "cafe"))[1]?.map(row => row.id)).toEqual(["3"])
    expect((await testSearch("drops", "during"))[1]?.map(row => row.id)).toEqual(["5"])
  })

  it("reads rows() in pages until a page is shorter than the limit", async () => {
    source = Array.from({ length: 450 }, (_, position) => ({ id: `row-${String(position).padStart(3, "0")}`, title: "Paged", text: null }))
    const pages: SearchPage[] = []
    onPage = async (page) => {
      pages.push(page)
    }
    expect((await rebuildSearch("drops"))[1]).toEqual({ index: "drops", added: 450, removed: 3, rows: 450 })
    expect(pages).toEqual([{ after: undefined, limit: 200 }, { after: "row-199", limit: 200 }, { after: "row-399", limit: 200 }])
  })

  it("returns an error for rows() that give a bad page, and changes nothing", async () => {
    source = [{ id: "1", title: "A", text: null }, { id: "1", title: "B", text: null }]
    const [twice] = await rebuildSearch("drops")
    expect(twice?.code).toBe("SEARCH_ROWS_INVALID")
    onPage = async () => {
      throw new Error("down")
    }
    const [failed] = await rebuildSearch("drops")
    expect(failed?.code).toBe("SEARCH_ROWS_INVALID")
    expect(failed?.cause).toBeInstanceOf(Error)
    expect((await listSearchIndexes())[1]?.[0]?.entries).toBe(3)
  })

  it("throws for a bad row or an unknown index, and returns a Database error from an operation", async () => {
    expect(() => useSearch("drops").put({ id: "" })).toThrow(expect.objectContaining({ code: "SEARCH_ROW_INVALID" }))
    expect(() => useSearch("drops").put({ id: "1", title: 3 as unknown as string })).toThrow(expect.objectContaining({ code: "SEARCH_ROW_INVALID" }))
    expect(() => useSearch("nope")).toThrow(expect.objectContaining({ code: "SEARCH_INDEX_UNKNOWN" }))
    expect((await testSearch("nope", "x"))[0]?.code).toBe("SEARCH_INDEX_UNKNOWN")
    await harness.exec(name === "SQLite" ? "DROP TABLE vitehub_search_rows" : "DROP TABLE vitehub_search")
    const [error] = await listSearchIndexes()
    expect(searchErrors.is(error)).toBe(true)
    expect(error?.code).toBe("SEARCH_DATABASE_FAILED")
  })
})

it("gives the same rows for the same queries on SQLite and Postgres", async () => {
  const words = ["block", "BLOCK", "blo", "editor edi", "edicion", "rapida", "c", "c++", "e-mail", "mail", "#42", "42", "cafe", "café", "nandu", "naive", "resume", "a", "la", "x", "secret private", "notes about", "the"]
  const results: Record<string, string[][]> = {}
  for (const [name, createHarness] of [["sqlite", sqliteHarness], ["postgres", postgresHarness]] as const) {
    const harness = await createHarness()
    installSearch({ indexes: { drops: dropsIndex }, useDatabase: () => harness.db })
    for (const drop of drops) await harness.batch([harness.insert(drop), ...useSearch("drops").put(entry(drop))])
    results[name] = []
    for (const query of words) results[name].push((await harness.find(query, "ana")).concat(await harness.find(query, "bob")).map(row => row.id).sort())
  }
  expect(results.postgres).toEqual(results.sqlite)
})

it("folds the same accents in the Postgres snippet function as in the text", () => {
  const file = readFileSync(new URL("../migrations/0001_search.postgresql.sql", import.meta.url), "utf8")
  const { from, to } = postgresFoldTable()
  expect(file).toContain(`accented text := '${from}';`)
  expect(file).toContain(`plain_letters text := '${to}';`)
  expect([...from].length).toBe([...to].length)
})
