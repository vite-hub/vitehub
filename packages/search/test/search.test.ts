import { readFileSync } from "node:fs"

import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { desc, eq } from "drizzle-orm"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle } from "drizzle-orm/libsql"
import { pgTable, text as pgText } from "drizzle-orm/pg-core"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Miniflare } from "miniflare"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { toMigrationSql } from "../../database/src/internal/contributed-migrations.ts"
import { createCloudflareD1HttpDb } from "../../database/src/runtime/d1-http.ts"
import { withPostgresBatch } from "../../database/src/runtime/postgres-batch.ts"
import { searchStatements } from "../src/database.ts"
import { defineSearch, searchErrors, snippetParts, useSearch } from "../src/index.ts"
import { searchOperations } from "../src/operations.ts"
import { installSearch, listSearchIndexes, rebuildSearch, testSearch } from "../src/runtime.ts"
import { MATCH_END, MATCH_START, postgresFoldTable, queryWords, storedText, textWords } from "../src/text.ts"

import type { SearchPage, SearchRebuildResult, SearchRow } from "../src/index.ts"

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
  explain: (statement: unknown, verbose?: boolean) => Promise<string>
}

function sqliteFind(db: ReturnType<typeof drizzle>, query: string, owner: string) {
  const match = useSearch("drops").match(query)
  return db.select({ id: sqliteDrops.id, score: match.score, snippet: match.snippet }).from(sqliteDrops).innerJoin(match, eq(match.id, sqliteDrops.id)).where(eq(sqliteDrops.owner, owner)).orderBy(desc(match.score)).limit(20)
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
      return await sqliteFind(db, query, owner)
    },
    batch: async statements => await db.batch(statements as [never]),
    async explain(statement, verbose) {
      const query = (statement as { toSQL: () => { sql: string, params: unknown[] } }).toSQL()
      const result = await client.execute({ sql: `EXPLAIN${verbose ? "" : " QUERY PLAN"} ${query.sql}`, args: query.params as string[] })
      return result.rows.map(row => String(verbose ? row.opcode : row.detail)).join("\n")
    },
  }
}

let worker: Miniflare | undefined

afterAll(async () => {
  await worker?.dispose()
})

async function d1Harness(): Promise<Harness> {
  worker ??= new Miniflare({ compatibilityDate: "2026-07-30", d1Databases: ["DB"], modules: true, script: "export default { fetch: () => new Response('') }" })
  const d1 = await worker.getD1Database("DB")
  const dropTables = ["drops", "vitehub_search", "vitehub_search_rows"].map(table => `DROP TABLE IF EXISTS ${table}`)
  await d1.batch([...dropTables, ...migration("sqlite"), dropsTable].map(statement => d1.prepare(statement)))
  const db = drizzleD1(d1 as never)
  return {
    db,
    exec: async statement => await d1.prepare(statement).run(),
    insert: drop => db.insert(sqliteDrops).values(drop),
    async find(query, owner) {
      const match = useSearch("drops").match(query)
      return await db.select({ id: sqliteDrops.id, score: match.score, snippet: match.snippet }).from(sqliteDrops).innerJoin(match, eq(match.id, sqliteDrops.id)).where(eq(sqliteDrops.owner, owner)).orderBy(desc(match.score)).limit(20)
    },
    batch: async statements => await db.batch(statements as [never]),
    async explain(statement) {
      const query = (statement as { toSQL: () => { sql: string, params: unknown[] } }).toSQL()
      const result = await d1.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).bind(...query.params).all<{ detail: string }>()
      return result.results.map(row => row.detail).join("\n")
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
    async explain(statement, verbose) {
      const query = (statement as { toSQL: () => { sql: string, params: unknown[] } }).toSQL()
      await client.exec("SET enable_seqscan = off")
      const result = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN${verbose ? " (VERBOSE)" : ""} ${query.sql}`, query.params)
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
let pageCap = Number.POSITIVE_INFINITY

const dropsIndex = defineSearch({
  fields: ["title", "text"],
  async rows(page) {
    const rows = source.filter(row => page.after === undefined || row.id > page.after).sort((left, right) => left.id.localeCompare(right.id)).slice(0, Math.min(page.limit, pageCap))
    await onPage(page)
    return rows
  },
})

function entry(drop: Drop): SearchRow<readonly ["title", "text"]> {
  return { id: drop.id, title: drop.title, text: drop.body }
}

let notes: Array<SearchRow<readonly ["title", "summary", "text"]>> = []

const notesIndex = defineSearch({
  fields: ["title", "summary", "text"],
  rows: page => notes.filter(row => page.after === undefined || row.id > page.after).slice(0, page.limit),
})

async function rebuildAll(name: string): Promise<SearchRebuildResult[]> {
  const results: SearchRebuildResult[] = []
  let [error, result] = await rebuildSearch(name)
  for (;;) {
    if (error) throw error
    results.push(result!)
    if (!result!.next) return results
    ;[error, result] = await rebuildSearch(name, result!.next)
  }
}

function counts(result: SearchRebuildResult) {
  return { added: result.added, updated: result.updated, removed: result.removed, rows: result.rows, done: !result.next }
}

it("counts replacements over D1 HTTP when the endpoint only returns rows", async () => {
  const client = createClient({ url: ":memory:" })
  for (const statement of migration("sqlite")) await client.execute(statement)
  const db = createCloudflareD1HttpDb({ token: "test", url: "https://example.com/raw" }, {}, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const results = await client.batch((body.batch ?? [body]).map(({ sql, params }: { sql: string, params: string[] }) => ({ sql, args: params })))
    return Response.json({ success: true, result: results.map(({ columns, rows }) => ({ success: true, results: { columns, rows: rows.map(row => Array.from(row)) } })) })
  })
  let title = "First"
  const index = defineSearch({ fields: ["title"], rows: page => page.after === undefined ? [{ id: "1", title }] : [] })
  installSearch({ indexes: { notes: index }, useDatabase: () => db })
  expect((await rebuildSearch("notes"))[1]).toMatchObject({ added: 1 })
  title = "Second"
  expect((await rebuildSearch("notes"))[1]).toMatchObject({ updated: 1 })
})

describe.each([["SQLite", sqliteHarness], ["D1", d1Harness], ["Postgres", postgresHarness]])("search on %s", (name, createHarness) => {
  let harness: Harness

  beforeEach(async () => {
    harness = await createHarness()
    source = []
    notes = []
    onPage = async () => {}
    pageCap = Number.POSITIVE_INFINITY
    installSearch({ indexes: { drops: dropsIndex, notes: notesIndex }, useDatabase: () => harness.db })
    await harness.batch(drops.flatMap(drop => [harness.insert(drop), ...useSearch("drops").put(entry(drop))]))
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
    const output = searchOperations.find(operation => operation.name === "search-index.test")?.cli?.format?.((await testSearch("drops", "editor"))[1])
    const scores = String(output).split("\n").slice(1, 3).map(line => line.split(/\s+/)[1])
    expect(scores).toEqual(rows.map(row => row.score.toPrecision(3)))
    expect(scores[0]).not.toBe(scores[1])
  })

  it("leaves no index row when a statement of the batch fails", async () => {
    await expect(harness.batch([...useSearch("drops").put({ id: "9", title: "Ghost", text: "ghost row" }), harness.insert(drops[0]!)])).rejects.toThrow()
    expect((await testSearch("drops", "ghost"))[1]).toEqual([])
    await expect(harness.batch([...useSearch("drops").remove("1"), harness.insert(drops[0]!)])).rejects.toThrow()
    expect((await testSearch("drops", "block"))[1]?.map(row => row.id).sort()).toEqual(["1", "2"])
  })

  it("does not restore text removed after rows() read the page", async () => {
    source = drops.map(entry)
    onPage = async () => {
      onPage = async () => {}
      source = source.filter(row => row.id !== "2")
      await harness.batch(useSearch("drops").remove("2"))
    }
    expect((await rebuildSearch("drops"))[1]).toMatchObject({ added: 0, rows: 2 })
    expect((await testSearch("drops", "secret"))[1]).toEqual([])
  })

  it("retries a page when an insert moves a changed row past its end", async () => {
    pageCap = 2
    source = drops.map(entry).map(row => row.id === "2" ? { ...row, title: "Revised" } : row)
    onPage = async () => {
      onPage = async () => {}
      const earlier = { id: "0", title: "Earlier", text: "" }
      source.push(earlier)
      await harness.batch(useSearch("drops").put(earlier))
    }
    const results = await rebuildAll("drops")
    expect(results.at(-1)).toMatchObject({ rows: 4, updated: 1, added: 0, removed: 0 })
    expect((await testSearch("drops", "revised"))[1]?.map(row => row.id)).toEqual(["2"])
  })

  it("replaces the text of a row, and removes many rows in one call", async () => {
    await harness.batch(useSearch("drops").put({ id: "1", title: "Renamed", text: null }))
    expect((await testSearch("drops", "editor"))[1]?.map(row => row.id)).toEqual(["2"])
    expect((await testSearch("drops", "renamed"))[1]?.map(row => row.id)).toEqual(["1"])
    const ids = Array.from({ length: 100 }, (_, position) => `many-${position}`)
    await harness.batch(ids.flatMap(id => useSearch("drops").put({ id, title: "Many", text: id })))
    expect((await listSearchIndexes())[1]).toEqual([{ name: "drops", fields: ["title", "text"], entries: 103 }, { name: "notes", fields: ["title", "summary", "text"], entries: 0 }])
    await harness.batch(useSearch("drops").remove([...ids, "1", "1"]))
    expect((await listSearchIndexes())[1]?.[0]?.entries).toBe(2)
  })

  it("keeps the entries of two indexes apart, also for the same id", async () => {
    notes = [{ id: "1", title: "Block memo" }]
    await harness.batch(useSearch("notes").put(notes[0]!))
    expect((await testSearch("notes", "block"))[1]?.map(row => row.id)).toEqual(["1"])
    expect((await testSearch("drops", "memo"))[1]).toEqual([])
    expect((await harness.find("memo", "ana"))).toEqual([])
    await harness.batch(useSearch("drops").remove("1"))
    expect((await testSearch("notes", "block"))[1]?.map(row => row.id)).toEqual(["1"])
    expect((await rebuildSearch("drops"))[1]).toEqual({ index: "drops", added: 0, updated: 0, removed: 2, rows: 0 })
    expect((await rebuildSearch("notes"))[1]).toEqual({ index: "notes", added: 0, updated: 0, removed: 0, rows: 1 })
    expect((await listSearchIndexes())[1]?.map(index => [index.name, index.entries])).toEqual([["drops", 0], ["notes", 1]])
    expect((await testSearch("notes", "block"))[1]?.map(row => row.id)).toEqual(["1"])
  })

  it("takes the snippet from a field with a word of the query, and reads the symbols of an email as spaces", async () => {
    await harness.batch(useSearch("notes").put({ id: "split", title: "Unrelated heading", summary: "alpha report", text: "beta numbers" }))
    const [split] = (await testSearch("notes", "alpha beta"))[1]!
    expect(snippetParts(split!.snippet).filter(part => part.match).length).toBeGreaterThan(0)
    expect(split!.snippet).not.toContain("Unrelated")
    await harness.batch(useSearch("drops").put({ id: "mail", title: "Contact", text: "Write to ada@example.com today" }))
    const [mail] = (await testSearch("drops", "example"))[1]!
    expect(snippetParts(mail!.snippet).filter(part => part.match).map(part => part.text)).toEqual(["example"])
    expect(snippetParts(mail!.snippet).map(part => part.text).join("")).toContain("ada@example.com")
  })

  it.runIf(name === "SQLite")("filters matching ids without loading the FTS5 text", async () => {
    const match = useSearch("drops").match("block")
    const query = (harness.db as ReturnType<typeof drizzle>).select({ id: match.id }).from(match)
    const plan = await harness.explain(query, true)
    expect(plan).toContain("VFilter")
    expect(plan).not.toContain("VColumn")
    expect(await harness.explain(query)).toContain("SEARCH vitehub_search_rows USING INTEGER PRIMARY KEY (rowid=?)")
  })

  it.runIf(name === "SQLite")("looks up owner-filtered results by application id", async () => {
    const query = sqliteFind(harness.db as ReturnType<typeof drizzle>, "block", "ana")
    expect(await harness.explain(query)).toContain("SEARCH drops USING INDEX sqlite_autoindex_drops_1 (id=?)")
  })

  it.runIf(name === "Postgres")("builds the snippet only for the rows that the query returns", async () => {
    const match = useSearch("drops").match("block")
    const query = (harness.db as ReturnType<typeof drizzlePostgres>).select({ id: postgresDrops.id, snippet: match.snippet }).from(postgresDrops).innerJoin(match, eq(match.id, postgresDrops.id)).orderBy(desc(match.score)).limit(1)
    const plan = await harness.explain(query, true)
    const limit = plan.indexOf("Limit")
    const sort = plan.indexOf("Sort")
    expect(limit).toBeGreaterThanOrEqual(0)
    expect(sort).toBeGreaterThan(limit)
    expect(plan.slice(limit, sort)).toContain("vitehub_search_snippet")
    expect(plan.slice(sort)).not.toContain("vitehub_search_snippet")
  })

  it.skipIf(name === "D1")("rebuilds a large index in calls that each read at most five pages or remove at most 2,500 entries", async () => {
    source = Array.from({ length: 2600 }, (_, position) => ({ id: `row-${String(position).padStart(4, "0")}`, title: "Bulk", text: null }))
    const pages: SearchPage[] = []
    onPage = async (page) => {
      pages.push(page)
    }
    expect((await rebuildAll("drops")).map(counts)).toEqual([
      { added: 1000, updated: 0, removed: 0, rows: 1000, done: false },
      { added: 2000, updated: 0, removed: 0, rows: 2000, done: false },
      { added: 2600, updated: 0, removed: 3, rows: 2600, done: true },
    ])
    expect(pages.map(page => page.after)).toEqual([undefined, ...Array.from({ length: 13 }, (_, position) => `row-${String(position * 200 + 199).padStart(4, "0")}`)].flatMap((after, index) => index === 13 ? [after] : [after, after]))
    source = []
    expect((await rebuildAll("drops")).map(counts)).toEqual([
      { added: 0, updated: 0, removed: 2000, rows: 0, done: false },
      { added: 0, updated: 0, removed: 2600, rows: 0, done: true },
    ])
    expect((await listSearchIndexes())[1]?.[0]?.entries).toBe(0)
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
      source = source.map(row => row.id === "4" ? { ...row, title: "Newer text" } : row)
      await harness.batch([...useSearch("drops").put({ id: "4", title: "Newer text", text: "" }), ...useSearch("drops").put({ id: "5", title: "Added during the rebuild", text: "" })])
    }
    expect(await rebuildSearch("drops")).toEqual([undefined, { index: "drops", added: 1, updated: 0, removed: 1, rows: 3 }])
    expect((await testSearch("drops", "newer"))[1]?.map(row => row.id)).toEqual(["4"])
    expect((await testSearch("drops", "old"))[1]).toEqual([])
    expect((await testSearch("drops", "secret"))[1]).toEqual([])
    expect((await testSearch("drops", "cafe"))[1]?.map(row => row.id)).toEqual(["3"])
    expect((await testSearch("drops", "during"))[1]?.map(row => row.id)).toEqual(["5"])
  })

  it("replaces the text that differs from rows(), and keeps the text of a put() after rows() read it", async () => {
    source = drops.map(entry).map(row => ({ ...row, title: row.id === "2" ? row.title : `Changed ${row.title}` }))
    let calls = 0
    onPage = async () => {
      calls++
      if (calls !== 2) return
      await harness.batch(useSearch("drops").put({ id: "1", title: "Newest title", text: drops[0]!.body }))
    }
    expect(await rebuildSearch("drops")).toEqual([undefined, { index: "drops", added: 0, updated: 1, removed: 0, rows: 3 }])
    expect((await testSearch("drops", "newest"))[1]?.map(row => row.id)).toEqual(["1"])
    expect((await testSearch("drops", "changed"))[1]?.map(row => row.id)).toEqual(["3"])
    expect((await testSearch("drops", "block"))[1]?.map(row => row.id)).toEqual(["2"])
    source = source.map(row => row.id === "1" ? { ...row, title: "Newest title" } : row)
    calls = 0
    expect(await rebuildSearch("drops")).toEqual([undefined, { index: "drops", added: 0, updated: 0, removed: 0, rows: 3 }])
  })

  it("refuses the cursor of another index, and keeps the entries of the index", async () => {
    await harness.batch(useSearch("notes").put({ id: "1", title: "Block memo" }))
    const cursor = { index: "drops", upTo: 1_000_000, mark: 1, removedTo: 0, added: 0, updated: 0, removed: 0, rows: 0 }
    const [error] = await rebuildSearch("notes", cursor)
    expect(searchErrors.SEARCH_CURSOR_INVALID.is(error)).toBe(true)
    expect((await testSearch("notes", "memo"))[1]?.map(row => row.id)).toEqual(["1"])
    const rebuild = searchOperations.find(operation => operation.name === "search-index.rebuild")!
    expect(await rebuild.input["~standard"].validate({ index: "notes", cursor })).toMatchObject({ value: { index: "notes", cursor } })
    source = Array.from({ length: 6 }, (_, position) => ({ id: `row-${position}`, title: "Row", text: null }))
    pageCap = 1
    expect((await rebuildSearch("drops"))[1]?.next?.index).toBe("drops")
  })

  it("keeps the text of a later rebuild when an earlier rebuild that runs at the same time writes after it", async () => {
    source = drops.map(entry).map(row => row.id === "1" ? { ...row, title: "Second title" } : row)
    let calls = 0
    onPage = async () => {
      if (++calls !== 2) return
      source = source.map(row => row.id === "1" ? { ...row, title: "Third title" } : row)
      expect(await rebuildSearch("drops")).toEqual([undefined, { index: "drops", added: 0, updated: 1, removed: 0, rows: 3 }])
    }
    expect((await rebuildSearch("drops"))[0]).toBeUndefined()
    expect((await testSearch("drops", "third"))[1]?.map(row => row.id)).toEqual(["1"])
    expect((await testSearch("drops", "second"))[1]).toEqual([])
    expect((await listSearchIndexes())[1]?.[0]?.entries).toBe(3)
  })

  it("counts a replacement only in the rebuild that wrote the same target text first", async () => {
    source = drops.map(entry).map(row => row.id === "1" ? { ...row, title: "Shared title" } : row)
    let calls = 0
    onPage = async () => {
      if (++calls === 2) expect((await rebuildSearch("drops"))[1]).toMatchObject({ updated: 1 })
    }
    expect((await rebuildSearch("drops"))[1]).toMatchObject({ updated: 0 })
  })

  it("keeps the current text when an earlier rebuild that runs at the same time writes before it", async () => {
    source = drops.map(entry).map(row => row.id === "1" ? { ...row, title: "Third title" } : row)
    let calls = 0
    onPage = async () => {
      if (++calls !== 2) return
      source = source.map(row => row.id === "1" ? { ...row, title: "Second title" } : row)
      expect((await rebuildSearch("drops"))[0]).toBeUndefined()
      source = source.map(row => row.id === "1" ? { ...row, title: "Third title" } : row)
    }
    expect((await rebuildSearch("drops"))[1]).toMatchObject({ updated: 1 })
    expect((await testSearch("drops", "third"))[1]?.map(row => row.id)).toEqual(["1"])
    expect((await testSearch("drops", "second"))[1]).toEqual([])
  })

  it.skipIf(name === "D1")("writes put() and remove() in a transaction, and changes nothing when it rolls back", async () => {
    const db = harness.db as { transaction: (run: (tx: object) => Promise<void>) => Promise<void> }
    const run = async (statements: readonly unknown[]) => {
      for (const statement of statements) await statement
    }
    await db.transaction(async tx => await run([...useSearch("drops").put({ id: "7", title: "Committed row", text: null }, { transaction: tx }), ...useSearch("drops").remove("3", { transaction: tx })]))
    expect((await testSearch("drops", "committed"))[1]?.map(row => row.id)).toEqual(["7"])
    expect((await testSearch("drops", "cafe"))[1]).toEqual([])
    await expect(db.transaction(async (tx) => {
      await run([...useSearch("drops").put({ id: "8", title: "Rolled back", text: null }, { transaction: tx }), ...useSearch("drops").remove("7", { transaction: tx })])
      throw new Error("roll back")
    })).rejects.toThrow("roll back")
    expect((await testSearch("drops", "rolled"))[1]).toEqual([])
    expect((await testSearch("drops", "committed"))[1]?.map(row => row.id)).toEqual(["7"])
  })

  it("finds the words of each script by the word, its start, its case, and its NFD form, and keeps other words apart", async () => {
    const words = ["йод", "Ёлка", "мой", "ガイド", "ブログ", "हिन्दी", "ελληνικά", "λόγος", "العَرَبِيَّة", "tiếng Việt", "Łódź", "한국어", "ไทยที่", "İstanbul"]
    await harness.batch(words.flatMap((word, position) => {
      const id = `word-${position}`
      return [harness.insert({ id, owner: "cy", title: word, body: "" }), ...useSearch("drops").put({ id, title: position % 2 ? word.normalize("NFD") : word, text: null })]
    }))
    for (const [position, word] of words.entries()) {
      for (const query of new Set([word, word.normalize("NFD"), word.toUpperCase(), word.toLowerCase(), [...word.normalize("NFC")].slice(0, 2).join("")])) {
        const rows = await harness.find(query, "cy")
        expect(rows.map(row => row.id), query).toContain(`word-${position}`)
      }
      const [row] = await harness.find(word, "cy")
      expect(snippetParts(row!.snippet).map(part => part.text).join("")).toBe(word.normalize("NFC"))
    }
    for (const other of ["カイド", "ホロク", "हनद", "иод", "елка", "мои", "λογοσ"]) expect(await harness.find(other, "cy"), other).toEqual([])
    expect((await harness.find("tieng viet", "cy")).map(row => row.id)).toEqual(["word-9"])
    expect((await harness.find("łodz", "cy")).map(row => row.id)).toEqual(["word-10"])
    expect(await harness.find("lodz", "cy")).toEqual([])
  })

  it("uses each provider's documented boundaries for emoji and long words", async () => {
    const drop = { id: "boundaries", owner: "cy", title: "hello🧑world", body: "a".repeat(501) }
    await harness.batch([harness.insert(drop), ...useSearch("drops").put(entry(drop))])
    expect((await harness.find("world", "cy")).map(row => row.id)).toEqual(name === "Postgres" ? [drop.id] : [])
    expect((await harness.find("aaa", "cy")).map(row => row.id)).toEqual(name === "Postgres" ? [] : [drop.id])
  })

  it("saves a row with a long text, and indexes its first words", async () => {
    const text = Array.from({ length: 150_000 }, (_, position) => `word${position.toString(36)}`).join(" ")
    await harness.batch([harness.insert({ id: "long", owner: "ana", title: "Long", body: text }), ...useSearch("drops").put({ id: "long", title: "Long", text })])
    expect((await harness.find("word0 word1 lon", "ana")).map(row => row.id)).toEqual(["long"])
    expect((await harness.find("word2bi", "ana")).map(row => row.id)).toEqual(["long"])
  })

  it("reads rows() in pages until a page is empty", async () => {
    source = Array.from({ length: 450 }, (_, position) => ({ id: `row-${String(position).padStart(3, "0")}`, title: "Paged", text: null }))
    const pages: SearchPage[] = []
    onPage = async (page) => {
      pages.push(page)
    }
    expect((await rebuildSearch("drops"))[1]).toEqual({ index: "drops", added: 450, updated: 0, removed: 3, rows: 450 })
    expect(pages).toEqual([undefined, undefined, "row-199", "row-199", "row-399", "row-399", "row-449"].map(after => ({ after, limit: 200 })))
  })

  it("keeps the entries of later rows when rows() gives fewer rows than the limit", async () => {
    source = Array.from({ length: 250 }, (_, position) => ({ id: `row-${String(position).padStart(3, "0")}`, title: "Capped", text: null }))
    expect((await rebuildSearch("drops"))[1]).toEqual({ index: "drops", added: 250, updated: 0, removed: 3, rows: 250 })
    pageCap = 100
    expect((await rebuildSearch("drops"))[1]).toEqual({ index: "drops", added: 0, updated: 0, removed: 0, rows: 250 })
    expect((await listSearchIndexes())[1]?.[0]?.entries).toBe(250)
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
    await harness.exec(name === "Postgres" ? "DROP TABLE vitehub_search" : "DROP TABLE vitehub_search_rows")
    const [error] = await listSearchIndexes()
    expect(searchErrors.is(error)).toBe(true)
    expect(error?.code).toBe("SEARCH_DATABASE_FAILED")
  })
})

it("gives the same rows for the same queries on SQLite and Postgres", async () => {
  const words = ["block", "BLOCK", "blo", "editor edi", "edicion", "rapida", "c", "c++", "e-mail", "mail", "#42", "42", "cafe", "café", "nandu", "naive", "resume", "a", "la", "x", "secret private", "notes about", "the"]
  const results: Record<string, string[][]> = {}
  for (const [name, createHarness] of [["sqlite", sqliteHarness], ["d1", d1Harness], ["postgres", postgresHarness]] as const) {
    const harness = await createHarness()
    installSearch({ indexes: { drops: dropsIndex }, useDatabase: () => harness.db })
    await harness.batch(drops.flatMap(drop => [harness.insert(drop), ...useSearch("drops").put(entry(drop))]))
    results[name] = []
    for (const query of words) results[name].push((await harness.find(query, "ana")).concat(await harness.find(query, "bob")).map(row => row.id).sort())
  }
  expect(results.d1).toEqual(results.sqlite)
  expect(results.postgres).toEqual(results.sqlite)
})

it("folds the same accents in the Postgres snippet function as in the text", () => {
  const file = readFileSync(new URL("../migrations/0001_search.postgresql.sql", import.meta.url), "utf8")
  const { from, to } = postgresFoldTable()
  expect(file).toContain(`accented text := '${from}';`)
  expect(file).toContain(`plain_letters text := '${to}';`)
  expect([...from].length).toBe([...to].length)
})

it("uses the composite rebuild index for nextMark and unseen without temporary sorting on SQLite and Postgres", async () => {
  const sqlite = createClient({ url: ":memory:" })
  for (const statement of migration("sqlite")) await sqlite.execute(statement)
  const sqliteNextMark = (await sqlite.execute({ sql: "EXPLAIN QUERY PLAN SELECT max(seen) FROM vitehub_search_rows WHERE idx = ?", args: ["drops"] })).rows.map(row => String(row.detail)).join("\n")
  const sqliteUnseenFirst = (await sqlite.execute({ sql: "EXPLAIN QUERY PLAN SELECT row, seen FROM vitehub_search_rows WHERE idx = ? AND seen < ? AND row <= ? ORDER BY seen ASC, row ASC LIMIT ?", args: ["drops", 2, 100, 500] })).rows.map(row => String(row.detail)).join("\n")
  const sqliteUnseenNext = (await sqlite.execute({ sql: "EXPLAIN QUERY PLAN SELECT row, seen FROM vitehub_search_rows WHERE idx = ? AND seen = ? AND row > ? AND row <= ? UNION ALL SELECT row, seen FROM vitehub_search_rows WHERE idx = ? AND seen > ? AND seen < ? AND row <= ? ORDER BY seen ASC, row ASC LIMIT ?", args: ["drops", 0, 50, 100, "drops", 0, 2, 100, 500] })).rows.map(row => String(row.detail)).join("\n")
  expect(sqliteNextMark).toContain("vitehub_search_rows_idx_seen_row")
  expect(sqliteUnseenFirst).toContain("vitehub_search_rows_idx_seen_row")
  expect(sqliteUnseenFirst).not.toContain("TEMP B-TREE")
  expect(sqliteUnseenNext).toContain("vitehub_search_rows_idx_seen_row")
  expect(sqliteUnseenNext).not.toContain("TEMP B-TREE")

  const db = drizzle({ client: sqlite })
  const stmts = searchStatements(db)
  await sqlite.execute("INSERT INTO vitehub_search_rows (idx, id, seen) VALUES ('drops', 'a', 0), ('drops', 'b', 1), ('drops', 'c', 0), ('drops', 'd', 1), ('drops', 'e', 2), ('drops', 'f', 0)")
  const collected: Array<{ row: number, seen: number }> = []
  let after: { row: number, seen: number } | undefined
  for (;;) {
    const page = await stmts.unseen("drops", 2, after, 5, 2)
    collected.push(...page)
    if (page.length < 2) break
    after = page.at(-1)!
  }
  expect(collected).toEqual([
    { row: 1, seen: 0 },
    { row: 3, seen: 0 },
    { row: 2, seen: 1 },
    { row: 4, seen: 1 },
  ])
  sqlite.close()

  const pg = new PGlite()
  for (const statement of migration("postgresql")) await pg.exec(statement)
  await pg.exec("SET enable_seqscan = off")
  const pgNextMark = (await pg.query<{ "QUERY PLAN": string }>("EXPLAIN SELECT max(seen) FROM vitehub_search WHERE idx = $1", ["drops"])).rows.map(row => row["QUERY PLAN"]).join("\n")
  const pgUnseen = (await pg.query<{ "QUERY PLAN": string }>("EXPLAIN SELECT row, seen FROM vitehub_search WHERE idx = $1 AND seen < $2 AND (seen, row) > ($3, $4) AND row <= $5 ORDER BY seen ASC, row ASC LIMIT $6", ["drops", 2, 0, 50, 100, 500])).rows.map(row => row["QUERY PLAN"]).join("\n")
  await pg.exec("RESET enable_seqscan")
  expect(pgNextMark).toContain("vitehub_search_idx_seen_row")
  expect(pgUnseen).toContain("vitehub_search_idx_seen_row")
  expect(pgUnseen).not.toContain("Sort")

  const pgDb = drizzlePostgres({ client: pg })
  const pgStmts = searchStatements(pgDb)
  await pg.exec("INSERT INTO vitehub_search (idx, id, f0, f1, f2, f3, doc, seen) VALUES ('drops', 'a', 'Cloud guide', 'alpha', '', '', to_tsvector('simple', 'cloud guide alpha'), 0), ('drops', 'b', 'Cloud cloud guide', 'beta', '', '', to_tsvector('simple', 'cloud cloud guide beta'), 1), ('drops', 'c', 'Cloud', 'gamma', '', '', to_tsvector('simple', 'cloud gamma'), 0), ('drops', 'd', 'Keep', 'delta', '', '', to_tsvector('simple', 'keep delta'), 2)")
  const pgCollected: Array<{ row: number, seen: number }> = []
  let pgAfter: { row: number, seen: number } | undefined
  for (;;) {
    const page = await pgStmts.unseen("drops", 2, pgAfter, 10, 2)
    pgCollected.push(...page)
    if (page.length < 2) break
    pgAfter = page.at(-1)!
  }
  expect(pgCollected.map(entry => [entry.seen, entry.row])).toEqual([[0, 1], [0, 3], [1, 2]])
  const top = await pgStmts.best("drops", queryWords("cloud"), 2)
  expect(top).toHaveLength(2)
  expect(top[0]!.id).toBe("b")
  expect(top[0]!.snippet).toContain(MATCH_START)
  await pg.close()
})

it("batches SQLite addAbsent within the D1 parameter limit without overwriting existing rows", async () => {
  const client = createClient({ url: ":memory:" })
  for (const statement of migration("sqlite")) await client.execute(statement)
  const db = drizzle({ client })
  const statements = searchStatements(db)
  await db.batch(statements.put("drops", { id: "row-0", fields: ["Existing title", "Keep me"] }) as [never])

  const entries = Array.from({ length: 200 }, (_, position) => ({
    id: `row-${position}`,
    fields: position === 0 ? ["Should not overwrite", ""] : [`Title "${position}"`, `{"json": ${position}} café`, "", ""],
  }))
  const batch = statements.addAbsent("drops", entries)
  expect(batch.length).toBeLessThanOrEqual(10)
  for (const statement of batch) {
    const compiled = (statement as unknown as { toSQL: () => { params: unknown[] } }).toSQL()
    expect(compiled.params.length).toBeLessThanOrEqual(100)
  }
  await db.batch(batch as [never])

  expect(await statements.count("drops")).toBe(200)
  const existing = await statements.stored("drops", ["row-0", "row-1", "row-199"])
  expect(existing.find(entry => entry.id === "row-0")?.fields).toEqual(["Existing title", "Keep me", "", ""])
  expect(existing.find(entry => entry.id === "row-1")?.fields).toEqual(["Title \"1\"", "{\"json\": 1} café", "", ""])
  expect(existing.find(entry => entry.id === "row-199")?.fields).toEqual(["Title \"199\"", "{\"json\": 199} café", "", ""])
})

it("matches reference tokenization across ASCII, Unicode, emoji, markers, and length limits", () => {
  const markers = new RegExp(`[${MATCH_START}${MATCH_END}]`, "g")
  const wordChar = /[\p{L}\p{N}\p{Co}\p{M}]/u
  const markChar = /\p{M}/u
  const removedMarks = new Set([0x300, 0x301, 0x302, 0x303, 0x304, 0x306, 0x307, 0x308, 0x309, 0x30A, 0x30B, 0x30C, 0x30F, 0x311, 0x31B, 0x323, 0x324, 0x325, 0x326, 0x327, 0x328, 0x32D, 0x32E, 0x330, 0x331])
  const reference = (input: string) => {
    const out: Array<{ text: string, folded: string }> = []
    let raw = ""
    let folded = ""
    for (const ch of `${input.replace(markers, " ").normalize("NFC")} `) {
      if (wordChar.test(ch)) {
        raw += ch
        const code = ch.codePointAt(0)!
        if (!removedMarks.has(code)) {
          const lower = ch.toLowerCase()
          let next = [...lower].length === 1 ? lower : ch
          if (next === "ς") next = "σ"
          const nextCode = next.codePointAt(0)!
          if ((nextCode >= 0xC0 && nextCode <= 0x24F) || (nextCode >= 0x1E00 && nextCode <= 0x1EFF)) {
            const [base = next, ...marks] = next.normalize("NFD")
            if (marks.length && marks.every(mark => markChar.test(mark))) next = base.toLowerCase()
          }
          folded += next
        }
        continue
      }
      if (folded && folded.length <= 500) out.push({ text: raw, folded })
      raw = ""
      folded = ""
    }
    return out
  }

  const allAscii = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code)).join("")
  const samples = [
    "",
    "   ",
    allAscii,
    "Hello_World-42 foo@bar.com C++ #99",
    "a".repeat(500),
    "a".repeat(501),
    "MixedCaseWord trailing",
    `before${MATCH_START}match${MATCH_END}after`,
    "e\u0301 cafe\u0301",
    "\u0301",
    "La edición del bloque es rápida. Café naïve résumé",
    "йод Ёлка мой ガイド ブログ हिन्दी ελληνικά λόγος العَرَبِيَّة tiếng Việt Łódź 한국어 ไทยที่ İstanbul",
    "hello🧑world 🚀 test",
    "ascii prefix " + "word ".repeat(50) + "é",
  ]
  for (const sample of samples) {
    expect(textWords(sample), JSON.stringify(sample)).toEqual(reference(sample))
    expect(storedText(sample)).toBe(sample.normalize("NFC").replace(markers, ""))
  }
})
