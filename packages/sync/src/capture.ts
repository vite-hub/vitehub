import { and, eq, isNull, sql } from "drizzle-orm"

import { syncChanges, syncColumns, syncState } from "./database.ts"

import type { SyncDatabase } from "./database.ts"

/** The names of the triggers of a table: insert, update, delete, and the replaced rows of an insert and an update. */
export function syncTriggerNames(table: string): readonly [string, string, string, string, string] {
  return [`vitehub_sync_${table}_insert`, `vitehub_sync_${table}_update`, `vitehub_sync_${table}_delete`, `vitehub_sync_${table}_replace_insert`, `vitehub_sync_${table}_replace_update`]
}

function quote(name: string): string {
  return `"${name.replaceAll("\"", "\"\"")}"`
}

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

const nowSql = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)"

interface UniqueColumn {
  name: string
  collation: string
}

interface Column {
  name: string
  type: string
}

function oldRowSql(columns: readonly Column[], row = "OLD"): string {
  const pairs = columns.map(({ name, type }) => `${literal(name)}, ${/^(?:blob|numeric)/i.test(type) ? `CAST(${row}.${quote(name)} AS text)` : `${row}.${quote(name)}`}`)
  let object = ""
  for (let start = 0; start < pairs.length; start += 60) {
    const part = `json_object(${pairs.slice(start, start + 60).join(", ")})`
    object = object ? `json_patch(${object}, ${part})` : part
  }
  return object
}

function syncTriggerStatements(table: string, key: Column, scope: readonly Column[], unique: readonly (readonly UniqueColumn[])[]): string[] {
  const [onInsert, onUpdate, onDelete, onReplaceInsert, onReplaceUpdate] = syncTriggerNames(table)
  const target = quote(table)
  const name = literal(table)
  const k = quote(key.name)
  const changes = `INSERT INTO "vitehub_sync_changes" ("table_name", "key", "op", "row", "created_at")`
  const dropPut = (row: "NEW" | "OLD") => `DELETE FROM "vitehub_sync_changes" WHERE "table_name" = ${name} AND "key" = ${row}.${k} AND "op" = 'put'`
  const put = `${dropPut("NEW")}; ${changes} VALUES (${name}, NEW.${k}, 'put', NULL, ${nowSql});`
  const old = oldRowSql([key, ...scope])
  const exit = (op: "delete" | "move", condition: string) => `${changes} SELECT ${name}, OLD.${k}, '${op}', ${old}, ${nowSql} WHERE ${condition};`
  const moved = scope.map(column => `OLD.${quote(column.name)} IS NOT NEW.${quote(column.name)}`).join(" OR ")
  const newKey = `OLD.${k} IS NOT NEW.${k}`
  const match = (columns: readonly UniqueColumn[], qualifier: string) => `(${columns.map(({ name: column, collation }) => `${qualifier}${quote(column)} = NEW.${quote(column)} COLLATE ${quote(collation)}`).join(" AND ")})`
  const conflict = unique.length === 0
    ? "(0)"
    : unique.length === 1
      ? `(${match(unique[0]!, `"t".`)})`
      : `"t".${k} IN (${unique.map(columns => `SELECT ${k} FROM ${target} WHERE ${match(columns, "")}`).join(" UNION ")})`
  const replaced = (other: string) => `${changes} SELECT ${name}, "t".${k}, 'move', ${oldRowSql([key, ...scope], `"t"`)}, ${nowSql} FROM ${target} AS "t" WHERE ${other} AND ${conflict};`
  return [
    `CREATE TRIGGER ${quote(onInsert)} AFTER INSERT ON ${target} BEGIN ${put} END`,
    [
      `CREATE TRIGGER ${quote(onUpdate)} AFTER UPDATE ON ${target} BEGIN`,
      exit("delete", newKey),
      `${dropPut("OLD")} AND ${newKey};`,
      ...moved ? [exit("move", `OLD.${k} IS NEW.${k} AND (${moved})`)] : [],
      put,
      "END",
    ].join(" "),
    `CREATE TRIGGER ${quote(onDelete)} AFTER DELETE ON ${target} BEGIN ${dropPut("OLD")}; ${exit("delete", "1")} END`,
    `CREATE TRIGGER ${quote(onReplaceInsert)} BEFORE INSERT ON ${target} BEGIN ${replaced("1")} END`,
    `CREATE TRIGGER ${quote(onReplaceUpdate)} BEFORE UPDATE ON ${target} BEGIN ${replaced(`"t".${k} IS NOT OLD.${k}`)} END`,
  ]
}

const installed = new WeakMap<object, Map<string, Set<string>>>()

const maxAttempts = 3

/**
 * Registers the scope columns `columns` (SQL names) of a table, and makes its triggers name the key and every
 * registered column that the table has. Runs before Sync answers a request, so no browser holds rows before their
 * scope columns are in the triggers. Each process checks once for each table and new column: `owner` is the `db` of
 * the `SyncServices`, which stays the same for every request.
 *
 * Each install raises the floor, so every client with a cursor gets a full snapshot: triggers that were missing, such as
 * after a migration rebuilt the table, missed writes, and older exits lack a new scope column.
 * `reserve` leaves room for both batches of an attempt before it registers columns.
 */
export async function captureChanges(owner: object, db: SyncDatabase, table: string, key: string, columns: readonly string[], reserve?: (calls: number) => void): Promise<void> {
  let tables = installed.get(owner)
  if (!tables) installed.set(owner, tables = new Map())
  const done = tables.get(table)
  if (done && columns.every(column => column === key || done.has(column))) return
  const names = syncTriggerNames(table)
  for (let attempt = 1; ; attempt++) {
    reserve?.(2)
    const [, registered, shape, existing, indexes] = await db.batch([
      db.run(sql`INSERT OR IGNORE INTO ${syncColumns} (${sql.identifier("table_name")}, ${sql.identifier("column")}) SELECT ${table}, value FROM json_each(${JSON.stringify(columns)})`),
      db.select({ column: syncColumns.column }).from(syncColumns).where(eq(syncColumns.tableName, table)),
      db.all<Column>(sql`SELECT name, type FROM pragma_table_xinfo(${table}) WHERE hidden <> 1`),
      db.all<{ name: string, sql: string }>(sql`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ${table} AND name LIKE 'vitehub\\_sync\\_%' ESCAPE '\\'`),
      db.all<{ index: string, column: string | null, collation: string }>(sql`SELECT il.name AS "index", ii.name AS "column", ii.coll AS "collation" FROM pragma_index_list(${table}) AS il JOIN pragma_index_xinfo(il.name) AS ii WHERE il."unique" = 1 AND ii."key" = 1 ORDER BY il.name, ii.seqno`),
    ])
    const types = new Map(shape.map(column => [column.name, column.type]))
    const scope = registered.map(row => row.column).filter(column => column !== key && types.has(column)).sort()
    const unique = new Map<string, (UniqueColumn | null)[]>()
    for (const { index, column, collation } of indexes) unique.set(index, [...unique.get(index) ?? [], column === null ? null : { name: column, collation }])
    const uniqueColumns = [...unique.values()].filter((columns): columns is UniqueColumn[] => columns.every(column => column !== null))
    const wanted = syncTriggerStatements(table, { name: key, type: types.get(key) ?? "text" }, scope.map(column => ({ name: column, type: types.get(column) ?? "" })), uniqueColumns)
    const current = new Map(existing.map(trigger => [trigger.name, trigger.sql]))
    if (existing.length === names.length && names.every((name, index) => current.get(name) === wanted[index])) {
      tables.set(table, new Set(scope))
      return
    }
    try {
      await db.batch([
        db.run(sql`INSERT INTO ${syncColumns} (${sql.identifier("table_name")}, ${sql.identifier("column")}) SELECT ${table}, NULL WHERE (SELECT count(*) FROM ${syncColumns} WHERE ${syncColumns.tableName} = ${table}) <> ${registered.length}`),
        ...existing.map(trigger => db.run(sql.raw(`DROP TRIGGER IF EXISTS ${quote(trigger.name)}`))),
        ...wanted.map(statement => db.run(sql.raw(statement))),
        ...raiseFloor(db, table),
      ])
      tables.set(table, new Set(scope))
      return
    }
    catch (error) {
      if (attempt >= maxAttempts) throw error
    }
  }
}

function raiseFloor(db: SyncDatabase, table: string) {
  const marker = and(eq(syncChanges.tableName, table), eq(syncChanges.key, ""), eq(syncChanges.op, "move"), isNull(syncChanges.row))
  return [
    db.run(sql`INSERT INTO ${syncChanges} (${sql.identifier("table_name")}, ${sql.identifier("key")}, ${sql.identifier("op")}, ${sql.identifier("row")}, ${sql.identifier("created_at")}) VALUES (${table}, '', 'move', NULL, ${sql.raw(nowSql)})`),
    db.run(sql`INSERT INTO ${syncState} (${sql.identifier("table_name")}, ${sql.identifier("floor")}) SELECT ${table}, max(${syncChanges.seq}) FROM ${syncChanges} WHERE ${marker} ON CONFLICT (${sql.identifier("table_name")}) DO UPDATE SET ${sql.identifier("floor")} = max(${sql.identifier("floor")}, excluded.${sql.identifier("floor")})`),
    db.delete(syncChanges).where(marker),
  ]
}
