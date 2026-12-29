/**
 * The tables of Search and the statements on them. Every index shares one fixed set of tables, which the static SQL
 * migrations of `migrations/` create.
 *
 * SQLite: the FTS5 table `vitehub_search` holds the text, and `vitehub_search_rows` maps each (index, id) to the rowid
 * of its FTS5 row, so a write or a removal finds the FTS5 row by rowid and never scans it.
 *
 * Postgres: `vitehub_search` holds the text and a `tsvector` with a GIN index. The words of the `tsvector` come from
 * `text.ts`, so Postgres folds accents as SQLite does.
 *
 * `row` grows with each write: `put()` gives the entry a new `row`. A rebuild removes only entries with a `row` from
 * before it started, and replaces the text of an entry only if its `row` and its text did not change since it read
 * them, so it never undoes a write that ran during the rebuild, or the text of a later rebuild that runs at the same time.
 *
 * `seen` is the number of the last rebuild whose `rows()` gave the id. Each rebuild takes a number higher than every
 * `seen` of the index, sets it on each id that `rows()` gives, and then removes the entries with a lower `seen` and a
 * `row` up to the last `row` at its start. A rebuild never lowers `seen`, so two rebuilds at the same time do not remove
 * the ids of each other. On SQLite, `put()` makes a new entry with `seen` 0. That is safe, because its new `row` is higher
 * than the last `row` at the start of each running rebuild.
 */
import { and, asc, desc, eq, gt, inArray, is, lt, lte, sql } from "drizzle-orm"
import { bigint, customType, integer as pgInteger, PgAsyncDatabase, pgTable, text as pgText } from "drizzle-orm/pg-core"
import { integer, sqliteTable, text, unionAll } from "drizzle-orm/sqlite-core"

import { MATCH_END, MATCH_START, postgresDocument, postgresQuery, sqliteMatchExpression } from "./text.ts"

import type { TextWord } from "./text.ts"

import type { AnyRelations, SQL } from "drizzle-orm"
import type { BatchItem } from "drizzle-orm/batch"
import type { PgColumn, PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase, SQLiteColumn } from "drizzle-orm/sqlite-core"

/** The names of the tables of Search. */
export const searchTableNames = { entries: "vitehub_search", rows: "vitehub_search_rows" } as const

const sqliteEntries = sqliteTable("vitehub_search", {
  rowid: integer("rowid").notNull(),
  idx: text("idx").notNull(),
  f0: text("f0").notNull(),
  f1: text("f1").notNull(),
  f2: text("f2").notNull(),
  f3: text("f3").notNull(),
})

const sqliteRows = sqliteTable("vitehub_search_rows", {
  row: integer("row").primaryKey({ autoIncrement: true }),
  idx: text("idx").notNull(),
  id: text("id").notNull(),
  seen: integer("seen").notNull().default(0),
})

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" })

const postgresEntries = pgTable("vitehub_search", {
  row: bigint("row", { mode: "number" }).generatedByDefaultAsIdentity().primaryKey(),
  idx: pgText("idx").notNull(),
  id: pgText("id").notNull(),
  f0: pgText("f0").notNull(),
  f1: pgText("f1").notNull(),
  f2: pgText("f2").notNull(),
  f3: pgText("f3").notNull(),
  doc: tsvector("doc").notNull(),
  seen: pgInteger("seen").notNull().default(0),
})

type SqliteDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations>
type PostgresDatabase = PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

/** A Drizzle Database of a ViteHub app, or a transaction on it: SQLite (libSQL, D1) or Postgres. */
export type SearchDatabase = SqliteDatabase | PostgresDatabase

/** One entry to write: the id and the text of each field, most important first. */
export interface SearchEntry {
  id: string
  fields: readonly string[]
}

/** One entry that the index has: its `row`, and the text of its four fields. */
export interface StoredEntry {
  id: string
  row: number
  fields: readonly string[]
}

/** One row that `search-index.test` found. */
export interface SearchTestRow {
  id: string
  score: number
  snippet: string
}

/** One stale row returned by `unseen()` with its `(seen, row)` keyset position. */
export interface UnseenRow {
  row: number
  seen: number
}

/** The statements of one dialect. Each `BatchItem` runs in the app's `db.batch()` or transaction. */
export interface SearchStatements {
  put: (index: string, entry: SearchEntry) => BatchItem[]
  remove: (index: string, ids: readonly string[]) => BatchItem[]
  /** Adds the entries that the index does not have yet, and keeps the text of the ones it has. */
  addAbsent: (index: string, entries: readonly SearchEntry[]) => BatchItem[]
  /**
   * Replaces the text of the stored entry. It changes nothing if a `put()` gave the entry a new `row`, or if another
   * rebuild changed its text since `stored()` read it.
   */
  replace: (stored: StoredEntry, entry: SearchEntry) => BatchItem[]
  removeRows: (rows: readonly number[]) => BatchItem[]
  /** Sets `seen` to `mark` on the entries of the list of ids, unless their `seen` is higher. */
  mark: (index: string, ids: readonly string[], mark: number) => BatchItem[]
  match: (index: string, words: readonly TextWord[], alias: string) => unknown
  count: (index: string) => Promise<number>
  /** The entries of the list of ids that the index has, in one query. */
  stored: (index: string, ids: readonly string[]) => Promise<StoredEntry[]>
  /** The best rows of the index for the words, with no access rule. */
  best: (index: string, words: readonly TextWord[], limit: number) => Promise<SearchTestRow[]>
  lastRow: () => Promise<number>
  /** A number higher than each `seen` of the index, for a new rebuild. */
  nextMark: (index: string) => Promise<number>
  /** The `(seen, row)` entries of the index with `seen < mark` and `row <= upTo` after `after`, in `(seen, row)` order. */
  unseen: (index: string, mark: number, after: UnseenRow | undefined, upTo: number, limit: number) => Promise<UnseenRow[]>
}

const chunkSize = 90
const sqliteInsertRowsChunkSize = 30
const sqliteInsertEntriesMaxBytes = 256_000

function chunks<T>(values: readonly T[], size = chunkSize): T[][] {
  const parts: T[][] = []
  for (let start = 0; start < values.length; start += size) parts.push(values.slice(start, start + size))
  return parts
}

function entryChunks(values: readonly SearchEntry[]): SearchEntry[][] {
  const parts: SearchEntry[][] = []
  let current: SearchEntry[] = []
  let bytes = 0
  for (const entry of values) {
    const size = entry.id.length + entry.fields.reduce((total, value) => total + value.length, 0) + 16
    if (current.length && (current.length >= chunkSize || bytes + size > sqliteInsertEntriesMaxBytes)) {
      parts.push(current)
      current = []
      bytes = 0
    }
    current.push(entry)
    bytes += size
  }
  if (current.length) parts.push(current)
  return parts
}

function field(entry: SearchEntry, position: number): string {
  return entry.fields[position] ?? ""
}

function sqliteIdIn(column: SQLiteColumn, ids: readonly string[]): SQL {
  return sql`${column} in (select value from json_each(${JSON.stringify(ids)}))`
}

function postgresIdIn(column: PgColumn, ids: readonly string[]): SQL {
  return sql`${column} in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`
}

const sqliteWeights = "0, 1.0, 0.4, 0.2, 0.1"

function sqliteMatch(db: SqliteDatabase, index: string, words: readonly TextWord[], alias: string) {
  const entries = sqliteEntries
  const rows = sqliteRows
  if (!words.length) return db.select({ id: rows.id, score: sql<number>`0`.as("score"), snippet: sql<string>`''`.as("snippet") }).from(rows).where(sql`0`).as(alias)
  return db.select({
    id: rows.id,
    score: sql<number>`-bm25(${entries}, ${sql.raw(sqliteWeights)})`.mapWith(Number).as("score"),
    snippet: sql<string>`snippet(${entries}, -1, ${MATCH_START}, ${MATCH_END}, '…', 24)`.as("snippet"),
  })
    .from(entries)
    .innerJoin(rows, eq(rows.row, entries.rowid))
    .where(and(sql`${entries} match ${sqliteMatchExpression(words)}`, sql`+${rows.idx} = ${index}`))
    .as(alias)
}

function sqliteStatements(db: SqliteDatabase): SearchStatements {
  const entries = sqliteEntries
  const rows = sqliteRows
  const key = (index: string, id: string) => and(eq(rows.idx, index), eq(rows.id, id))
  const rowOf = (index: string, id: string) => db.select({ row: rows.row }).from(rows).where(key(index, id))
  const insertText = (index: string, entry: SearchEntry) => db.insert(entries).select(db.select({
    rowid: rows.row,
    idx: rows.idx,
    f0: sql<string>`${field(entry, 0)}`.as("f0"),
    f1: sql<string>`${field(entry, 1)}`.as("f1"),
    f2: sql<string>`${field(entry, 2)}`.as("f2"),
    f3: sql<string>`${field(entry, 3)}`.as("f3"),
  }).from(rows).where(key(index, entry.id)))
  return {
    put: (index, entry) => [
      db.delete(entries).where(sql`${entries.rowid} = (${rowOf(index, entry.id)})`),
      db.delete(rows).where(key(index, entry.id)),
      db.insert(rows).values({ idx: index, id: entry.id }),
      insertText(index, entry),
    ],
    remove: (index, ids) => chunks(ids).flatMap(part => [
      db.delete(entries).where(sql`${entries.rowid} in (${db.select({ row: rows.row }).from(rows).where(and(eq(rows.idx, index), inArray(rows.id, part)))})`),
      db.delete(rows).where(and(eq(rows.idx, index), inArray(rows.id, part))),
    ]),
    addAbsent: (index, list) => {
      if (!list.length) return []
      const statements: BatchItem[] = chunks(list, sqliteInsertRowsChunkSize).map(part =>
        db.insert(rows).values(part.map(entry => ({ idx: index, id: entry.id }))).onConflictDoNothing(),
      )
      for (const part of entryChunks(list)) {
        const payload = JSON.stringify(part.map(entry => [entry.id, field(entry, 0), field(entry, 1), field(entry, 2), field(entry, 3)]))
        statements.push(db.insert(entries).select(
          db.select({
            rowid: rows.row,
            idx: rows.idx,
            f0: sql<string>`json_extract(entry.value, '$[1]')`.as("f0"),
            f1: sql<string>`json_extract(entry.value, '$[2]')`.as("f1"),
            f2: sql<string>`json_extract(entry.value, '$[3]')`.as("f2"),
            f3: sql<string>`json_extract(entry.value, '$[4]')`.as("f3"),
          })
            .from(sql`json_each(${payload}) as entry`)
            .innerJoin(rows, and(eq(rows.idx, index), sql`${rows.id} = json_extract(entry.value, '$[0]')`))
            .where(sql`not exists (select 1 from ${entries} where ${entries.rowid} = ${rows.row})`),
        ))
      }
      return statements
    },
    replace: (stored, entry) => [
      db.update(entries).set({ f0: field(entry, 0), f1: field(entry, 1), f2: field(entry, 2), f3: field(entry, 3) }).where(and(eq(entries.rowid, stored.row), ...[entries.f0, entries.f1, entries.f2, entries.f3].map((column, position) => eq(column, stored.fields[position] ?? "")))),
      db.select({ row: rows.row }).from(rows).where(and(eq(rows.row, stored.row), sql`changes() > 0`)),
    ],
    removeRows: list => [
      db.delete(entries).where(sql`${entries.rowid} in (select value from json_each(${JSON.stringify(list)}))`),
      db.delete(rows).where(sql`${rows.row} in (select value from json_each(${JSON.stringify(list)}))`),
    ],
    mark: (index, ids, mark) => [db.update(rows).set({ seen: sql`max(${rows.seen}, ${mark})` }).where(and(eq(rows.idx, index), sqliteIdIn(rows.id, ids)))],
    match: (index, words, alias) => sqliteMatch(db, index, words, alias),
    async count(index) {
      const [row] = await db.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(rows).where(eq(rows.idx, index))
      return row?.count ?? 0
    },
    async stored(index, ids) {
      const found = await db.select({ id: rows.id, row: rows.row, f0: entries.f0, f1: entries.f1, f2: entries.f2, f3: entries.f3 }).from(rows).innerJoin(entries, eq(entries.rowid, rows.row)).where(and(eq(rows.idx, index), sqliteIdIn(rows.id, ids)))
      return found.map(entry => ({ id: entry.id, row: entry.row, fields: [entry.f0, entry.f1, entry.f2, entry.f3] }))
    },
    async best(index, words, limit) {
      const match = sqliteMatch(db, index, words, "best")
      return await db.select({ id: match.id, score: match.score, snippet: match.snippet }).from(match).orderBy(desc(match.score)).limit(limit)
    },
    async lastRow() {
      const [row] = await db.select({ row: sql<number | null>`max(${rows.row})` }).from(rows)
      return Number(row?.row ?? 0)
    },
    async nextMark(index) {
      const [row] = await db.select({ seen: sql<number | null>`max(${rows.seen})` }).from(rows).where(eq(rows.idx, index))
      return Number(row?.seen ?? 0) + 1
    },
    async unseen(index, mark, after, upTo, limit) {
      if (!after) {
        return await db.select({ row: rows.row, seen: rows.seen })
          .from(rows)
          .where(and(eq(rows.idx, index), lt(rows.seen, mark), lte(rows.row, upTo)))
          .orderBy(asc(rows.seen), asc(rows.row))
          .limit(limit)
      }
      if (after.seen >= mark) return []
      return await unionAll(
        db.select({ row: rows.row, seen: rows.seen })
          .from(rows)
          .where(and(eq(rows.idx, index), eq(rows.seen, after.seen), gt(rows.row, after.row), lte(rows.row, upTo))),
        db.select({ row: rows.row, seen: rows.seen })
          .from(rows)
          .where(and(eq(rows.idx, index), gt(rows.seen, after.seen), lt(rows.seen, mark), lte(rows.row, upTo))),
      )
        .orderBy(asc(sql.identifier("seen")), asc(sql.identifier("row")))
        .limit(limit)
    },
  }
}

function postgresMatch(db: PostgresDatabase, index: string, words: readonly TextWord[], alias: string) {
  const table = postgresEntries
  if (!words.length) return db.select({ id: table.id, score: sql<number>`0`.as("score"), snippet: sql<string>`''`.as("snippet") }).from(table).where(sql`false`).as(alias)
  const query = sql`${postgresQuery(words)}::tsquery`
  return db.select({
    id: table.id,
    score: sql<number>`ts_rank(${table.doc}, ${query})`.mapWith(Number).as("score"),
    snippet: sql<string>`vitehub_search_snippet(${table.f0}, ${table.f1}, ${table.f2}, ${table.f3}, ${query})`.as("snippet"),
  })
    .from(table)
    .where(and(eq(table.idx, index), sql`${table.doc} @@ ${query}`))
    .as(alias)
}

function postgresStatements(db: PostgresDatabase): SearchStatements {
  const table = postgresEntries
  const text = (entry: SearchEntry) => ({
    f0: field(entry, 0),
    f1: field(entry, 1),
    f2: field(entry, 2),
    f3: field(entry, 3),
    doc: sql`${postgresDocument(entry.fields)}::tsvector`,
  })
  const values = (index: string, entry: SearchEntry) => ({ idx: index, id: entry.id, ...text(entry) })
  return {
    put: (index, entry) => [
      db.insert(table).values(values(index, entry)).onConflictDoUpdate({
        target: [table.idx, table.id],
        set: { f0: sql`excluded.f0`, f1: sql`excluded.f1`, f2: sql`excluded.f2`, f3: sql`excluded.f3`, doc: sql`excluded.doc`, row: sql`default` },
      }),
    ],
    remove: (index, ids) => chunks(ids).map(part => db.delete(table).where(and(eq(table.idx, index), inArray(table.id, part)))),
    addAbsent: (index, list) => chunks(list).map(part => db.insert(table).values(part.map(entry => values(index, entry))).onConflictDoNothing({ target: [table.idx, table.id] })),
    replace: (stored, entry) => [db.update(table).set(text(entry)).where(and(eq(table.row, stored.row), ...[table.f0, table.f1, table.f2, table.f3].map((column, position) => eq(column, stored.fields[position] ?? "")))).returning({ row: table.row })],
    removeRows: list => [db.delete(table).where(sql`${table.row} in (select jsonb_array_elements_text(${JSON.stringify(list)}::jsonb)::bigint)`)],
    mark: (index, ids, mark) => [db.update(table).set({ seen: sql`greatest(${table.seen}, ${mark})` }).where(and(eq(table.idx, index), postgresIdIn(table.id, ids)))],
    match: (index, words, alias) => postgresMatch(db, index, words, alias),
    async count(index) {
      const [row] = await db.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(table).where(eq(table.idx, index))
      return row?.count ?? 0
    },
    async stored(index, ids) {
      const found = await db.select({ id: table.id, row: table.row, f0: table.f0, f1: table.f1, f2: table.f2, f3: table.f3 }).from(table).where(and(eq(table.idx, index), postgresIdIn(table.id, ids)))
      return found.map(entry => ({ id: entry.id, row: entry.row, fields: [entry.f0, entry.f1, entry.f2, entry.f3] }))
    },
    async best(index, words, limit) {
      if (!words.length) return []
      const query = sql`${postgresQuery(words)}::tsquery`
      const rank = sql<number>`ts_rank(${table.doc}, ${query})`
      const ranked = db.$with("ranked").as(
        db.select({
          row: table.row,
          id: table.id,
          score: sql<number>`ts_rank(${table.doc}, ${query})`.mapWith(Number).as("score"),
        })
          .from(table)
          .where(and(eq(table.idx, index), sql`${table.doc} @@ ${query}`))
          .orderBy(desc(rank))
          .limit(limit),
      )
      return await db.with(ranked)
        .select({
          id: ranked.id,
          score: ranked.score,
          snippet: sql<string>`vitehub_search_snippet(${table.f0}, ${table.f1}, ${table.f2}, ${table.f3}, ${query})`.as("snippet"),
        })
        .from(ranked)
        .innerJoin(table, eq(table.row, ranked.row))
        .orderBy(desc(ranked.score))
    },
    async lastRow() {
      const [row] = await db.select({ row: sql<number | null>`max(${table.row})` }).from(table)
      return Number(row?.row ?? 0)
    },
    async nextMark(index) {
      const [row] = await db.select({ seen: sql<number | null>`max(${table.seen})` }).from(table).where(eq(table.idx, index))
      return Number(row?.seen ?? 0) + 1
    },
    async unseen(index, mark, after, upTo, limit) {
      return await db.select({ row: table.row, seen: table.seen })
        .from(table)
        .where(and(
          eq(table.idx, index),
          lt(table.seen, mark),
          after ? sql`(${table.seen}, ${table.row}) > (${after.seen}, ${after.row})` : undefined,
          lte(table.row, upTo),
        ))
        .orderBy(asc(table.seen), asc(table.row))
        .limit(limit)
    },
  }
}

/** The statements of Search on `db`, for its dialect. */
export function searchStatements(db: SearchDatabase): SearchStatements {
  return is(db, PgAsyncDatabase) ? postgresStatements(db) : sqliteStatements(db)
}
