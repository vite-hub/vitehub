import { readFileSync } from "node:fs"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { beforeEach, expect, it } from "vitest"

import { toMigrationSql } from "../../database/src/internal/contributed-migrations.ts"
import { defineSearch } from "../src/index.ts"
import { searchOperations } from "../src/operations.ts"
import { installSearch } from "../src/runtime.ts"

import type { SearchIndexSummary } from "../src/runtime.ts"
import type { SearchRebuildResult, SearchRow } from "../src/types.ts"

function operation(name: string) {
  const found = searchOperations.find(entry => entry.name === name)
  if (!found) throw new Error(`no operation ${name}`)
  return found
}

const run = (name: string, input: object) => operation(name).run(input, {} as never)
const print = (name: string, value: unknown) => operation(name).cli?.format?.(value as never) ?? ""

let notes: Array<SearchRow<readonly ["title", "text"]>> = []
let pageCap = Number.POSITIVE_INFINITY

const notesIndex = defineSearch({
  fields: ["title", "text"],
  rows: page => notes.filter(row => page.after === undefined || row.id > page.after).slice(0, Math.min(page.limit, pageCap)),
})

async function install(indexes: Record<string, typeof notesIndex>) {
  const client = createClient({ url: ":memory:" })
  const file = readFileSync(new URL("../migrations/0001_search.sqlite.sql", import.meta.url), "utf8")
  for (const statement of toMigrationSql(file).split("--> statement-breakpoint").map(part => part.trim()).filter(Boolean)) await client.execute(statement)
  installSearch({ indexes, useDatabase: () => drizzle({ client }) })
}

beforeEach(() => {
  notes = Array.from({ length: 6 }, (_, position) => ({ id: `n${position}`, title: `Note ${position}`, text: position === 2 ? "The block editor saves drafts" : null }))
  pageCap = Number.POSITIVE_INFINITY
})

it("lists the indexes with their fields and rows, and prints a hint when there is none", async () => {
  await install({})
  expect(print("search-index.list", await run("search-index.list", {}))).toBe("No search indexes. Add server/search/<name>.ts with defineSearch().\n")
  await install({ notes: notesIndex })
  const empty = await run("search-index.list", {}) as SearchIndexSummary[]
  expect(empty).toEqual([{ name: "notes", fields: ["title", "text"], entries: 0 }])
  await run("search-index.rebuild", { index: "notes" })
  const rows = await run("search-index.list", {}) as SearchIndexSummary[]
  expect(rows).toEqual([{ name: "notes", fields: ["title", "text"], entries: 6 }])
  expect(print("search-index.list", rows).split("\n")).toEqual([expect.stringMatching(/^INDEX\s+FIELDS\s+ROWS$/), expect.stringMatching(/^notes\s+title, text\s+6$/), ""])
})

it("rebuilds with next and cursor, and reports each call", async () => {
  await install({ notes: notesIndex })
  pageCap = 1
  const first = await run("search-index.rebuild", { index: "notes" }) as SearchRebuildResult
  expect(first).toMatchObject({ index: "notes", added: 5, rows: 5, next: { index: "notes" } })
  expect(print("search-index.rebuild", first)).toBe("Rebuilding notes: read 5 rows, added 5, updated 0, removed 0 so far. Call it again with `cursor` set to `next`.\n")
  const input = { index: "notes", cursor: first.next }
  const last = await run("search-index.rebuild", input) as SearchRebuildResult
  expect(last).toEqual({ index: "notes", added: 6, updated: 0, removed: 0, rows: 6 })
  expect(operation("search-index.rebuild").report?.(last as never, input as never)).toBe("Rebuilt notes: read 6 rows, added 6, updated 0, removed 0.")
  await expect(run("search-index.rebuild", { index: "missing" })).rejects.toMatchObject({ code: "SEARCH_INDEX_UNKNOWN" })
})

it("tests a query, prints the score and the marked snippet, and prints a hint when no row matches", async () => {
  await install({ notes: notesIndex })
  await run("search-index.rebuild", { index: "notes" })
  const rows = await run("search-index.test", { index: "notes", query: "edit" }) as Array<{ id: string, score: number }>
  expect(rows.map(row => row.id)).toEqual(["n2"])
  expect(print("search-index.test", rows).split("\n")).toEqual([expect.stringMatching(/^ID\s+SCORE\s+SNIPPET$/), expect.stringMatching(new RegExp(`^n2\\s+${rows[0]!.score.toPrecision(3)}\\s+.*\\[editor\\]`)), ""])
  expect(print("search-index.test", await run("search-index.test", { index: "notes", query: "missing" }))).toBe("No rows match.\n")
})
