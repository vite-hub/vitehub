import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { snippetParts } from "./text.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { Result } from "@vite-hub/runtime"
import type { SearchTestRow } from "./database.ts"
import type { SearchIndexSummary } from "./runtime.ts"
import type { SearchRebuildResult } from "./types.ts"

const runtime = () => import("./runtime.ts")

async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const [error, value] = await result
  if (error) throw error
  return value
}

function defineSearchOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "search-index", user: false })
}

const indexName = v.pipe(v.string(), v.minLength(1), v.description("The index name: the file name of server/search/<name>.ts."))

function formatList(rows: SearchIndexSummary[]): string {
  if (!rows.length) return "No search indexes. Add server/search/<name>.ts with defineSearch().\n"
  return `${table([["INDEX", "FIELDS", "ROWS"], ...rows.map(row => [row.name, row.fields.join(", "), String(row.entries)])])}\n`
}

function reportRebuild(row: SearchRebuildResult): string {
  return `Rebuilt ${row.index}: read ${row.rows} rows, added ${row.added}, updated ${row.updated}, removed ${row.removed}.`
}

function formatTest(rows: SearchTestRow[]): string {
  if (!rows.length) return "No rows match.\n"
  const marked = (snippet: string) => snippetParts(snippet).map(part => part.match ? `[${part.text}]` : part.text).join("").replaceAll(/\s+/g, " ")
  return `${table([["ID", "SCORE", "SNIPPET"], ...rows.map(row => [row.id, row.score.toFixed(3), marked(row.snippet)])])}\n`
}

const list = defineSearchOperation<Record<string, never>, SearchIndexSummary[]>({
  cli: { default: true, format: formatList },
  description: "List the search indexes of server/search/ with their fields and the number of rows in each.",
  input: v.object({}),
  kind: "read",
  mcp: { catalog: true },
  name: "search-index.list",
  run: async () => await unwrap((await runtime()).listSearchIndexes()),
})

const rebuild = defineSearchOperation<{ index: string }, SearchRebuildResult>({
  cli: { format: row => `${reportRebuild(row)}\n`, positional: ["index"] },
  description: "Add the rows of rows() that the index does not have, and remove the rows whose id rows() no longer gives. It does not change the text of a row that the index has, so a write during the rebuild keeps its newer text.",
  input: v.object({ index: indexName }),
  kind: "write",
  mcp: { catalog: true },
  name: "search-index.rebuild",
  run: async input => await unwrap((await runtime()).rebuildSearch(input.index)),
  report: reportRebuild,
})

const test = defineSearchOperation<{ index: string, query: string, limit?: number }, SearchTestRow[]>({
  cli: { format: formatTest, positional: ["index", "query"] },
  description: "Show the best rows of one index for a query, with their score and snippet. It applies no access rule of the app: use it to check the index, not to show results to users.",
  input: v.object({
    index: indexName,
    query: v.pipe(v.string(), v.description("The search text, such as \"block edi\".")),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100), v.description("At most this many rows, 1 to 100. The default is 10."))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "search-index.test",
  run: async input => await unwrap((await runtime()).testSearch(input.index, input.query, input.limit)),
})

/** The `search-index.*` operations: list, rebuild, and test. The Console, `vitehub search-index`, and MCP run them. */
export const searchOperations: readonly AnyOperation[] = [list, rebuild, test]

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"
