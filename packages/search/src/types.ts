import type { BatchItem } from "drizzle-orm/batch"
import type { SQL, Subquery } from "drizzle-orm"

/** One page that a rebuild asks for: the rows after the row whose id is `after`, at most `limit` of them. */
export interface SearchPage {
  /** The id of the last row of the previous page. `undefined` for the first page. */
  after: string | undefined
  limit: number
}

/**
 * One row of an index: its id and the text of each field. A field that is missing or `null` has no text. `put()` and a
 * rebuild write all the fields of the entry, so a field that is missing on an existing entry clears its old text too.
 */
export type SearchRow<Fields extends readonly string[] = readonly string[]> = { id: string } & { [Field in Fields[number]]?: string | null }

/** The result of `defineSearch()`. */
export interface SearchDefinition<Fields extends readonly string[] = readonly string[]> {
  /** The field names, most important first. */
  readonly fields: Fields
  /** The rows of the index, page by page. A rebuild reads them. */
  readonly rows: (page: SearchPage) => Promise<readonly SearchRow<Fields>[]> | readonly SearchRow<Fields>[]
}

/**
 * The indexes and the Database dialect of the app. The generated `.vitehub/search.d.ts` fills it, so `useSearch()`
 * knows each index name and its fields, and returns statements for the dialect of the app's Database.
 */
export interface SearchRegister {}

/** The indexes of the app, by name. */
export type RegisteredSearchIndexes = SearchRegister extends { indexes: infer Indexes } ? Indexes : Record<string, SearchDefinition>

/** The name of an index of the app. */
export type SearchIndexName = keyof RegisteredSearchIndexes & string

/** The Drizzle dialect of the app's Database: `sqlite` (SQLite, libSQL, D1) or `pg` (Postgres). */
export type SearchDialect = SearchRegister extends { dialect: infer Dialect extends "pg" | "sqlite" } ? Dialect : "sqlite"

/** The fields of the index `Name`. */
export type SearchFieldsOf<Name extends SearchIndexName> = RegisteredSearchIndexes[Name] extends SearchDefinition<infer Fields> ? Fields : readonly string[]

/** The columns of the `match()` subquery. */
export type SearchMatchColumns = {
  /** The id of the row, as `put()` stored it. */
  id: SQL.Aliased<string>
  /** How well the row matches. Higher is better. Compare scores of one query only. */
  score: SQL.Aliased<number>
  /**
   * A short part of the text around the matched words. Each matched word is between `` and ``.
   * `snippetParts()` splits it into parts to render as text.
   */
  snippet: SQL.Aliased<string>
}

/** The `match()` subquery. Join it to the app's table on `id`, and keep the app's access rule in the same query. */
export type SearchMatch = Subquery<string, SearchMatchColumns> & SearchMatchColumns

/** Statements for the app's `db.batch([...])`, or to await one by one on the app's transaction. */
export type SearchStatement = BatchItem<SearchDialect>

/** Options of `put()` and `remove()`. */
export interface SearchWriteOptions {
  /** Build the statements on this transaction of the app's Database, to await them in it. */
  transaction?: object
}

/** One search index. `put()` and `remove()` return statements and run nothing. */
export interface SearchIndex<Fields extends readonly string[] = readonly string[]> {
  readonly name: string
  readonly fields: Fields
  /** The statements that write the text of one row. Run them in the same batch as the row. */
  put: (row: SearchRow<Fields>, options?: SearchWriteOptions) => SearchStatement[]
  /** The statements that remove the rows with these ids. Run them in the same batch as the removal of the rows. */
  remove: (ids: string | readonly string[], options?: SearchWriteOptions) => SearchStatement[]
  /**
   * The rows that match `query`, as a subquery. Each word of the query must be the start of a word of the text; the
   * last word can be a part of a word, so `"block edi"` finds "block editor". Case and the accents of Latin letters do
   * not count. A query without letters or digits gives no rows.
   */
  match: (query: string) => SearchMatch
}

/** What a rebuild changed. The counts include the earlier calls of the same rebuild. */
export interface SearchRebuildResult {
  index: string
  /** Rows that the index did not have. */
  added: number
  /** Entries whose text was not the text of their row in `rows()`. */
  updated: number
  /** Entries whose id `rows()` no longer gives. */
  removed: number
  /** Rows that `rows()` gave. */
  rows: number
  /** Set while the rebuild is not complete. Give it to the next call to continue. */
  next?: SearchRebuildCursor
}

/** Where a rebuild continues. Give it back as it is. */
export interface SearchRebuildCursor {
  /** The index of the rebuild. A call for another index refuses the cursor. */
  index: string
  /** The last `row` of the index when the rebuild started. The rebuild removes no entry that was written after it. */
  upTo: number
  /** The number of the rebuild. The ids that `rows()` gives get it, and the removal takes the entries with a lower number. */
  mark: number
  /** The id of the last row of `rows()` that the rebuild wrote. */
  after?: string
  /** Set when the rebuild has read all of `rows()`: the last `row` that the removal checked. */
  removedTo?: number
  /** The `seen` value of the last row that the removal checked. */
  removedSeen?: number
  added: number
  updated: number
  removed: number
  rows: number
}
