/**
 * The server runtime of Search. The generated Nitro plugin calls `installSearch()` once with the definitions of
 * `server/search/` and the Database. `useSearch(name)` builds statements and subqueries on that Database and runs
 * nothing itself: the app runs the writes in its own batch and the subquery in its own query. The install lives in a
 * process slot, because Nuxt dev loads this package two times.
 */
import { isRecord } from "@vite-hub/internal/object"

import { searchStatements } from "./database.ts"
import { isSearchDefinition } from "./define.ts"
import { searchErrors } from "./errors.ts"
import { queryWords, storedText } from "./text.ts"

import type { Result } from "@vite-hub/runtime"
import type { BatchItem } from "drizzle-orm/batch"
import type { SearchDatabase, SearchEntry, SearchTestRow } from "./database.ts"
import type { SearchDefinition, SearchFieldsOf, SearchIndex, SearchIndexName, SearchMatch, SearchRebuildCursor, SearchRebuildResult, SearchStatement, SearchWriteOptions } from "./types.ts"

/** The app's Database: a Drizzle Database with `batch()`, as `useDatabase().db` returns it. */
export type SearchBatchDatabase = SearchDatabase & { batch: (statements: readonly BatchItem[]) => Promise<unknown> }

export interface InstallSearchOptions {
  /** The definitions, by index name. */
  indexes: Readonly<Record<string, unknown>>
  useDatabase: () => object
}

interface InstalledSearch {
  indexes: ReadonlyMap<string, SearchDefinition>
  useDatabase: () => SearchBatchDatabase
}

const installedKey = Symbol.for("vitehub.search.installed")
const indexNamePattern = /^[a-z0-9][a-z0-9-]*$/

/** Install the indexes of the app. The generated Nitro plugin calls it; a test calls it with a Database. */
export function installSearch(options: InstallSearchOptions): void {
  const indexes = new Map<string, SearchDefinition>()
  for (const [name, definition] of Object.entries(options.indexes)) {
    if (!indexNamePattern.test(name)) throw searchErrors.SEARCH_DEFINITION_INVALID({ message: `[vitehub] The search index name ${JSON.stringify(name)} must be lowercase letters, digits, and dashes, such as posts.` })
    if (!isSearchDefinition(definition)) throw searchErrors.SEARCH_DEFINITION_INVALID({ message: `[vitehub] server/search/${name}.ts must default-export defineSearch({ fields, rows }).` })
    indexes.set(name, definition)
  }
  // SAFETY: the app passes the Drizzle Database of `useDatabase()`, which has `batch()` on every ViteHub driver.
  Reflect.set(globalThis, installedKey, { indexes, useDatabase: options.useDatabase as () => SearchBatchDatabase } satisfies InstalledSearch)
}

function installed(): InstalledSearch {
  const value: unknown = Reflect.get(globalThis, installedKey)
  if (value === undefined) throw searchErrors.SEARCH_NOT_INSTALLED()
  // SAFETY: only installSearch() writes this process slot.
  return value as InstalledSearch
}

function definitionOf(search: InstalledSearch, name: string): SearchDefinition {
  const definition = search.indexes.get(name)
  if (!definition) throw searchErrors.SEARCH_INDEX_UNKNOWN({ index: name })
  return definition
}

function readEntry(definition: SearchDefinition, row: unknown): SearchEntry | string {
  if (!isRecord(row)) return `A row must be an object with an \`id\`, not ${JSON.stringify(row)}.`
  const id = row.id
  if (typeof id !== "string" || id === "") return `The \`id\` of a row must be a string that is not empty, not ${JSON.stringify(id)}. Use String(id) for a number.`
  const fields: string[] = []
  for (const field of definition.fields) {
    const value = row[field]
    if (value !== undefined && value !== null && typeof value !== "string") return `The field \`${field}\` of the row ${JSON.stringify(id)} must be a string, null, or undefined.`
    fields.push(typeof value === "string" ? storedText(value) : "")
  }
  return { id, fields }
}

function idList(ids: string | readonly string[]): string[] {
  const list = typeof ids === "string" ? [ids] : [...ids]
  const invalid = list.find(id => typeof id !== "string" || id === "")
  if (invalid !== undefined) throw searchErrors.SEARCH_ROW_INVALID({ message: `[vitehub] remove() takes ids that are strings and not empty, not ${JSON.stringify(invalid)}.` })
  return [...new Set(list)]
}

function databaseOf(search: InstalledSearch, options: SearchWriteOptions | undefined): SearchDatabase {
  // SAFETY: a transaction of the app's Drizzle Database has the same query builders as the Database.
  return (options?.transaction as SearchDatabase | undefined) ?? search.useDatabase()
}

function statementsOf(items: BatchItem[]): SearchStatement[] {
  // SAFETY: the generated `.vitehub/search.d.ts` sets `SearchDialect` to the dialect of the app's Database, which built them.
  return items as SearchStatement[]
}

/** The search index `name`, from `server/search/<name>.ts`. */
export function useSearch<Name extends SearchIndexName>(name: Name): SearchIndex<SearchFieldsOf<Name>> {
  const search = installed()
  const definition = definitionOf(search, name)
  const alias = `${name.replaceAll("-", "_")}_match`
  const index: SearchIndex = {
    name,
    fields: definition.fields,
    put(row, options) {
      const entry = readEntry(definition, row)
      if (typeof entry === "string") throw searchErrors.SEARCH_ROW_INVALID({ message: `[vitehub] ${entry}` })
      return statementsOf(searchStatements(databaseOf(search, options)).put(name, entry))
    },
    remove: (ids, options) => {
      const list = idList(ids)
      return list.length ? statementsOf(searchStatements(databaseOf(search, options)).remove(name, list)) : []
    },
    match(query) {
      if (typeof query !== "string") throw searchErrors.SEARCH_ROW_INVALID({ message: `[vitehub] match() takes the query text as a string, not ${JSON.stringify(query)}.` })
      // SAFETY: both dialects select `id`, `score`, and `snippet` as aliased columns of one subquery.
      return searchStatements(search.useDatabase()).match(name, queryWords(query), alias) as SearchMatch
    },
  }
  // SAFETY: `fields` is the field list of the definition that the generated types name for `Name`.
  return index as unknown as SearchIndex<SearchFieldsOf<Name>>
}

async function withDatabase<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return [undefined, await run()]
  }
  catch (error) {
    return [searchErrors.is(error) ? error : searchErrors.SEARCH_DATABASE_FAILED({ cause: error }), undefined]
  }
}

const pageSize = 200
const removalSize = 500
const stepsPerCall = 5

function sameText(stored: readonly string[], entry: SearchEntry): boolean {
  return stored.every((value, position) => value === (entry.fields[position] ?? ""))
}

async function readPage(name: string, definition: SearchDefinition, after: string | undefined): Promise<SearchEntry[]> {
  let page: unknown
  try {
    page = await definition.rows({ after, limit: pageSize })
  }
  catch (error) {
    throw searchErrors.SEARCH_ROWS_INVALID({ message: `[vitehub] rows() of the search index ${name} failed.`, cause: error })
  }
  if (!Array.isArray(page) || page.length > pageSize) throw searchErrors.SEARCH_ROWS_INVALID({ message: `[vitehub] rows() of the search index ${name} must return a list of at most ${pageSize} rows.` })
  return page.map((row) => {
    const entry = readEntry(definition, row)
    if (typeof entry === "string") throw searchErrors.SEARCH_ROWS_INVALID({ message: `[vitehub] rows() of the search index ${name}: ${entry}` })
    return entry
  })
}

async function writePage(db: SearchBatchDatabase, name: string, definition: SearchDefinition, entries: readonly SearchEntry[], cursor: SearchRebuildCursor): Promise<boolean> {
  const statements = searchStatements(db)
  const ids = entries.map(entry => entry.id)
  const stored = new Map((await statements.stored(name, ids)).map(entry => [entry.id, entry]))
  const needsWrite = entries.some(entry => {
    const current = stored.get(entry.id)
    return !current || !sameText(current.fields, entry)
  })
  const latest = needsWrite ? await readPage(name, definition, cursor.after) : entries
  if (latest.length !== ids.length || latest.some((entry, position) => entry.id !== ids[position])) return false
  const absent = latest.filter(entry => !stored.has(entry.id))
  const writes = statements.addAbsent(name, absent)
  const replacementResults: number[] = []
  const replaced: SearchEntry[] = []
  for (const entry of latest) {
    const current = stored.get(entry.id)
    if (!current || current.row > cursor.upTo || sameText(current.fields, entry)) continue
    writes.push(...statements.replace(current, entry))
    replacementResults.push(writes.length - 1)
    replaced.push(entry)
  }
  const marks = statements.mark(name, ids, cursor.mark)
  if (!replaced.length) writes.push(...marks)
  const results = await db.batch(writes)
  cursor.added += absent.length
  if (!replaced.length) return true
  const written = new Map((await statements.stored(name, replaced.map(entry => entry.id))).map(entry => [entry.id, entry]))
  if (Array.isArray(results)) cursor.updated += replacementResults.filter(index => results[index].length > 0).length
  for (const entry of replaced) {
    const current = written.get(entry.id)
    if (current && current.row === stored.get(entry.id)!.row && !sameText(current.fields, entry)) return false
  }
  await db.batch(marks)
  return true
}

/**
 * Make the index match `rows()`: add the rows that it does not have, replace the text that differs, and remove the
 * entries whose id `rows()` no longer gives. Before it adds or replaces text, it reads the page again, and it replaces the
 * text only if no `put()` and no other rebuild changed the entry since it read the index, so a write during the rebuild
 * keeps its newer text. When another rebuild changed the entry first, it does not count the replace. It reads the
 * page again if the same row still holds different text.
 *
 * One call writes at most 5 pages of `rows()` or removes at most 2,500 entries, so it stays in the query limit of one
 * Worker invocation. It runs `rows()` up to 10 times, because it reads a page again before it adds or replaces text. While
 * work remains, the result has `next`: call `rebuildSearch(name, next)` until it has none. Another index refuses `next`.
 */
export async function rebuildSearch(name: string, cursor?: SearchRebuildCursor): Promise<Result<SearchRebuildResult>> {
  const search = installed()
  const definition = search.indexes.get(name)
  if (!definition) return [searchErrors.SEARCH_INDEX_UNKNOWN({ index: name }), undefined]
  if (cursor && cursor.index !== name) return [searchErrors.SEARCH_CURSOR_INVALID({ index: name, cursor: cursor.index }), undefined]
  return await withDatabase(async () => {
    const db = search.useDatabase()
    const statements = searchStatements(db)
    const next: SearchRebuildCursor = cursor
      ? { ...cursor }
      : { index: name, upTo: await statements.lastRow(), mark: await statements.nextMark(name), added: 0, updated: 0, removed: 0, rows: 0 }
    for (let step = 0; step < stepsPerCall; step++) {
      if (next.removedTo === undefined) {
        const entries = await readPage(name, definition, next.after)
        if (!entries.length) {
          next.removedTo = 0
          delete next.after
          continue
        }
        const seen = new Set(next.after === undefined ? [] : [next.after])
        for (const entry of entries) {
          if (seen.has(entry.id)) throw searchErrors.SEARCH_ROWS_INVALID({ message: `[vitehub] rows() of the search index ${name} gave the row ${JSON.stringify(entry.id)} two times. Order the rows by id and return only the rows after \`after\`.` })
          seen.add(entry.id)
        }
        if (!await writePage(db, name, definition, entries, next)) continue
        next.rows += entries.length
        next.after = entries.at(-1)!.id
        continue
      }
      const after = next.removedSeen !== undefined
        ? { seen: next.removedSeen, row: next.removedTo }
        : next.removedTo > 0
          ? { seen: 0, row: next.removedTo }
          : undefined
      const stale = await statements.unseen(name, next.mark, after, next.upTo, removalSize)
      if (stale.length) await db.batch(statements.removeRows(stale.map(entry => entry.row)))
      next.removed += stale.length
      if (stale.length < removalSize) return { index: name, added: next.added, updated: next.updated, removed: next.removed, rows: next.rows }
      const last = stale.at(-1)!
      next.removedSeen = last.seen
      next.removedTo = last.row
    }
    return { index: name, added: next.added, updated: next.updated, removed: next.removed, rows: next.rows, next }
  })
}

/** One index of the app, for `search-index.list`. */
export interface SearchIndexSummary {
  name: string
  fields: readonly string[]
  /** The number of rows in the index. */
  entries: number
}

/** The indexes of the app, with the number of rows in each. */
export async function listSearchIndexes(): Promise<Result<SearchIndexSummary[]>> {
  const search = installed()
  return await withDatabase(async () => {
    const statements = searchStatements(search.useDatabase())
    const rows: SearchIndexSummary[] = []
    for (const [name, definition] of [...search.indexes].sort(([left], [right]) => left.localeCompare(right))) {
      rows.push({ name, fields: definition.fields, entries: await statements.count(name) })
    }
    return rows
  })
}

/**
 * The best rows of one index for `query`, without an access rule. It is for the operator: the Console, the CLI, and
 * MCP, which run without a user. App code joins `match()` to its own table instead.
 */
export async function testSearch(name: string, query: string, limit = 10): Promise<Result<SearchTestRow[]>> {
  const search = installed()
  if (!search.indexes.has(name)) return [searchErrors.SEARCH_INDEX_UNKNOWN({ index: name }), undefined]
  return await withDatabase(async () => {
    return await searchStatements(search.useDatabase()).best(name, queryWords(query), Math.max(1, Math.min(limit, 100)))
  })
}

export { searchTableNames } from "./database.ts"
export type { SearchTestRow }
