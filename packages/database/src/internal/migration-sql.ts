import type { DatabaseDialect } from "../types.ts"

import { scanSqlStatements, splitSqlStatements, statementBreakpoint } from "./sql-split.ts"

export { quoteIdentifier } from "./sql-identifier.ts"
export { splitSqlStatements } from "./sql-split.ts"

/** A statement in a pending migration that removes data. */
export interface DataLossStatement {
  reason: string
  statement: string
  /** The tables that lose data. Empty or missing when the loss is wider than tables, like `DROP SCHEMA`. */
  tables?: string[]
}

/** Columns of each table before a migration, from the previous Drizzle snapshot. `undefined` when the snapshot is missing. */
export type TableColumns = ReadonlyMap<string, readonly string[]>

/** A foreign key whose ON DELETE action changes rows of `table` when the table it references is dropped. */
export interface ReferencingKey {
  table: string
  columns: readonly string[]
  /** `CASCADE`, `SET NULL`, or `SET DEFAULT`. */
  onDelete: string
}

/** The foreign keys that reference each table before a migration, by referenced table in lower case. */
export type TableReferences = ReadonlyMap<string, readonly ReferencingKey[]>

const identifier = String.raw`(?:"(?:[^"]|"")+"|'(?:[^']|'')+'|\x60(?:[^\x60]|\x60\x60)+\x60|\[[^\]]+\]|[\w$]+)`
const qualifiedName = String.raw`(?:${identifier}\s*\.\s*)?${identifier}`
const schemaQualifiedTable = new RegExp(String.raw`^${identifier}\.(${identifier})$`)
const identifierGlobal = new RegExp(identifier, "g")
const trailingIdentifier = new RegExp(`${identifier}$`)
const qualifiedNameGlobal = new RegExp(qualifiedName, "g")
const leadingSchema = new RegExp(String.raw`^(${identifier})\.`)

/**
 * Adds Drizzle's `--> statement-breakpoint` between the statements of each part of a migration, such as a hand-written
 * file that Wrangler runs as one script, or a custom migration. Drizzle runs each part with one libSQL `execute()`,
 * which runs only the first statement and drops the rest without an error. A part with one statement stays as it is,
 * so a file that Drizzle Kit wrote keeps its bytes and its hash. The statements of a SQLite trigger body stay together.
 */
export function addStatementBreakpoints(sql: string, dialect: DatabaseDialect = "sqlite"): string {
  if (dialect === "postgresql") return addPartBreakpoints(sql, dialect)
  return breakpointParts(sql, dialect).map(part => addPartBreakpoints(part, dialect)).join(statementBreakpoint)
}

function breakpointParts(sql: string, dialect: DatabaseDialect): string[] {
  if (dialect === "sqlite") return sql.split(statementBreakpoint)
  const parts: string[] = []
  let start = 0
  for (const breakpoint of scanSqlStatements(sql, dialect).breakpoints) {
    parts.push(sql.slice(start, breakpoint))
    start = breakpoint + statementBreakpoint.length
  }
  return [...parts, sql.slice(start)]
}

const noTransactionMarker = "-- vitehub:no-transaction"

/** True when the first line that is not blank is `-- vitehub:no-transaction`. Postgres runs such a file outside a transaction. */
export function isNoTransactionMigration(sql: string): boolean {
  return sql.trimStart().split("\n", 1)[0]!.trim() === noTransactionMarker
}

/**
 * The parts of a migration that Drizzle runs one by one. A SQLite part has one statement, as `addStatementBreakpoints()`
 * cuts it. Postgres runs a part of several statements in one query, so its parts stay as written.
 */
export function migrationParts(sql: string, dialect: DatabaseDialect): string[] {
  return breakpointParts(dialect === "sqlite" ? addStatementBreakpoints(sql) : sql, dialect)
    .map(part => part.trim())
    .filter(part => splitSqlStatements(part, dialect).length)
}

function addPartBreakpoints(sql: string, dialect: DatabaseDialect): string {
  const { ends, statements } = scanSqlStatements(sql, dialect)
  if (statements.length < 2) return sql
  const cuts: number[] = []
  let trigger = false
  for (const [index, statement] of statements.entries()) {
    if (dialect === "sqlite" && /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(statement)) trigger = true
    if (trigger && !/^END\s*;$/i.test(statement)) continue
    trigger = false
    const end = ends[index]
    if (end !== undefined && index < statements.length - 1) cuts.push(end)
  }
  let result = ""
  let start = 0
  for (const cut of cuts) {
    result += `${sql.slice(start, cut)}\n${statementBreakpoint}\n`
    start = cut
  }
  return result + sql.slice(start)
}

function tableKey(name: string): string {
  return [...name.matchAll(identifierGlobal)].map(([part]) => {
    const value = /^["'`[]/.test(part) ? unquote(part) : part.toLowerCase()
    return /^[\w$]+$/.test(value) ? value : `"${value.replaceAll('"', '""')}"`
  }).join(".")
}

function unquote(name: string): string {
  const last = name.match(trailingIdentifier)?.[0] ?? name
  if (/^["'`]/.test(last)) return last.slice(1, -1).replaceAll(last[0]! + last[0]!, last[0]!)
  if (last.startsWith("[")) return last.slice(1, -1)
  return last
}

function listNames(list: string): string[] {
  return [...list.matchAll(identifierGlobal)].map(match => unquote(match[0]))
}

const dropTable = new RegExp(String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(${qualifiedName}(?:\s*,\s*${qualifiedName})*)`, "i")
const alterDrop = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${qualifiedName})\s+DROP\s+(?!CONSTRAINT\b|DEFAULT\b|NOT\s+NULL\b|EXPRESSION\b|IDENTITY\b)(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${identifier})`, "i")
const truncateTarget = String.raw`(?:ONLY\s+)?(${qualifiedName})(?:\s*\*)?`
const truncateTargetGlobal = new RegExp(truncateTarget, "gi")
const truncate = new RegExp(String.raw`^TRUNCATE\s+(?:TABLE\s+)?(${truncateTarget}(?:\s*,\s*${truncateTarget})*)`, "i")
const deleteFrom = new RegExp(String.raw`^DELETE\s+FROM\s+(${qualifiedName})`, "i")
const dropSchema = new RegExp(String.raw`^DROP\s+SCHEMA\s+(?:IF\s+EXISTS\s+)?(${identifier})`, "i")
const renameTable = new RegExp(String.raw`^ALTER\s+TABLE\s+(${qualifiedName})\s+RENAME\s+TO\s+(${qualifiedName})`, "i")
const copyRows = new RegExp(String.raw`^INSERT\s+INTO\s+(${qualifiedName})\s*\(([^)]*)\)\s*SELECT\b[\s\S]*?\bFROM\s+(${qualifiedName})`, "i")

interface Rebuild {
  copied?: string[]
}

function findRebuilds(statements: readonly string[]): Map<string, Rebuild> {
  const renamedTo = new Map<string, string>()
  for (const statement of statements) {
    const match = statement.match(renameTable)
    if (match) renamedTo.set(unquote(match[1]!).toLowerCase(), unquote(match[2]!).toLowerCase())
  }
  const rebuilds = new Map<string, Rebuild>()
  for (const target of renamedTo.values()) rebuilds.set(target, {})
  for (const statement of statements) {
    const match = statement.match(copyRows)
    if (!match) continue
    const into = unquote(match[1]!).toLowerCase()
    const from = unquote(match[3]!).toLowerCase()
    if (renamedTo.get(into) === from) rebuilds.set(from, { copied: listNames(match[2]!) })
  }
  return rebuilds
}

function describeRebuild(table: string, rebuild: Rebuild, before: TableColumns | undefined): string | undefined {
  const columns = before?.get(table.toLowerCase())
  if (!rebuild.copied || !columns) return `rebuilds table "${table}", and ViteHub cannot confirm that the copy keeps every column`
  const copied = new Set(rebuild.copied.map(column => column.toLowerCase()))
  const lost = columns.filter(column => !copied.has(column.toLowerCase()))
  if (!lost.length) return
  return `rebuilds table "${table}" without ${lost.length === 1 ? "column" : "columns"} ${lost.map(column => `"${column}"`).join(", ")}`
}

function describeReferencingRows(table: string, references: TableReferences | undefined, action: string): { reason: string, tables: string[] } | undefined {
  const keys: ReferencingKey[] = []
  const visited = new Set([table.toLowerCase()])
  const visit = (parent: string) => {
    for (const key of references?.get(parent) ?? []) {
      if (key.table.toLowerCase() === table.toLowerCase()) continue
      keys.push(key)
      const child = key.table.toLowerCase()
      if (key.onDelete === "CASCADE" && !visited.has(child)) {
        visited.add(child)
        visit(child)
      }
    }
  }
  visit(table.toLowerCase())
  if (!keys.length) return
  const actions = keys.map(key => `${key.onDelete === "CASCADE" ? "deletes the rows of" : "clears"} "${key.table}"."${key.columns.join(`", "`)}" (ON DELETE ${key.onDelete})`)
  return { reason: `${action} ${actions.join(", ")}`, tables: [...new Set(keys.map(key => tableKey(key.table)))] }
}

/**
 * Lists the statements of one migration that remove rows, columns, or tables.
 * `before` holds the columns of each table before the migration, so a SQLite table rebuild that keeps every column is safe.
 */
export function findDataLoss(statements: readonly string[], before?: TableColumns, references?: TableReferences, dialect: DatabaseDialect = "sqlite"): DataLossStatement[] {
  return findDataLossFromSplit(statements.flatMap(statement => splitSqlStatements(statement, dialect)), before, references)
}

/** Same as `findDataLoss()`, for statements that have already been split with `splitSqlStatements()`. */
export function findDataLossFromSplit(split: readonly string[], before?: TableColumns, references?: TableReferences): DataLossStatement[] {
  const rebuilds = findRebuilds(split)
  const found: DataLossStatement[] = []
  for (const statement of split) {
    const loss = classifyStatement(statement, rebuilds, before, references)
    if (loss) found.push({ ...loss, statement })
  }
  return found
}

function classifyStatement(statement: string, rebuilds: ReadonlyMap<string, Rebuild>, before: TableColumns | undefined, references: TableReferences | undefined): Omit<DataLossStatement, "statement"> | undefined {
  let match = statement.match(dropTable)
  if (match) {
    const losses = [...match[1]!.matchAll(qualifiedNameGlobal)].flatMap(([name]) => {
      const table = unquote(name)
      const rebuild = rebuilds.get(table.toLowerCase())
      if (!rebuild) {
        const referencing = describeReferencingRows(table, references, `drops table "${table}", which`)
        return [referencing ? { reason: referencing.reason, tables: [tableKey(name), ...referencing.tables] } : { reason: `drops table "${table}"`, tables: [tableKey(name)] }]
      }
      const reason = describeRebuild(table, rebuild, before)
      const referencing = describeReferencingRows(table, references, `rebuilds table "${table}", and dropping the old table`)
      return [
        ...(reason ? [{ reason, tables: [tableKey(name)] }] : []),
        ...(referencing ? [referencing] : []),
      ]
    })
    return losses.length ? { reason: losses.map(loss => loss.reason).join("; "), tables: losses.flatMap(loss => loss.tables) } : undefined
  }
  if ((match = statement.match(alterDrop))) return { reason: `drops column "${unquote(match[2]!)}" from "${unquote(match[1]!)}"`, tables: [tableKey(match[1]!)] }
  if ((match = statement.match(truncate))) {
    const targets = [...match[1]!.matchAll(truncateTargetGlobal)]
    const names = targets.map(target => target[1]!)
    const explicitOnly = targets.every(target => /^ONLY\b/i.test(target[0]))
      && !hasKeywordOutsideQuotes(statement.slice(match[0].length), "CASCADE")
    return { reason: names.map(name => `deletes every row of "${unquote(name)}"`).join("; "), tables: explicitOnly ? names.map(tableKey) : [] }
  }
  if ((match = statement.match(deleteFrom)) && !hasKeywordOutsideQuotes(statement, "WHERE")) {
    const table = unquote(match[1]!)
    const referencing = describeReferencingRows(table, references, `deletes every row of "${table}", which`)
    return referencing ? { reason: referencing.reason, tables: [tableKey(match[1]!), ...referencing.tables] } : { reason: `deletes every row of "${table}"`, tables: [tableKey(match[1]!)] }
  }
  if ((match = statement.match(dropSchema))) return { reason: `drops schema "${unquote(match[1]!)}"`, tables: [] }
  return undefined
}

function hasKeywordOutsideQuotes(sql: string, keyword: string): boolean {
  return keywordIndexes(sql, keyword).length > 0
}

function isWordCode(code: number): boolean {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 95
    || code === 36
}

function matchesAsciiKeyword(sql: string, index: number, keyword: string): boolean {
  const length = keyword.length
  if (index + length > sql.length) return false
  if (index > 0 && isWordCode(sql.charCodeAt(index - 1))) return false
  if (index + length < sql.length && isWordCode(sql.charCodeAt(index + length))) return false
  for (let offset = 1; offset < length; offset++) {
    let code = sql.charCodeAt(index + offset)
    if (code >= 97 && code <= 122) code -= 32
    if (code !== keyword.charCodeAt(offset)) return false
  }
  return true
}

function keywordIndexes(sql: string, keyword: string, scope: "all" | "top-level" = "all"): number[] {
  let depth = 0
  const found: number[] = []
  const firstCode = keyword.charCodeAt(0)
  const topLevel = scope === "top-level"
  let quote: "'" | '"' | "`" | "]" | undefined
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index]!
    const next = sql[index + 1]
    if (quote) {
      if (char === quote) {
        if (next === quote) index++
        else quote = undefined
      }
      continue
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char
      continue
    }
    if (char === "[") {
      quote = "]"
      continue
    }
    if (topLevel) {
      if (char === "(") depth++
      if (char === ")") depth--
      if (depth) continue
    }
    let code = sql.charCodeAt(index)
    if (code >= 97 && code <= 122) code -= 32
    if (code === firstCode && matchesAsciiKeyword(sql, index, keyword)) found.push(index)
  }
  return found
}

/** A migration with the statements it runs and the data loss that `findDataLoss()` found in them. */
export interface DataLossMigration {
  dataLoss: DataLossStatement[]
  statements: readonly string[]
}

const alterTable = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${qualifiedName})`, "i")
const referencedTable = new RegExp(String.raw`^\s*(${qualifiedName})`)
const createTable = new RegExp(String.raw`^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?(${qualifiedName})`, "i")
const createPostgresTable = new RegExp(String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${qualifiedName})`, "i")

/** Lists public or unqualified Postgres tables declared by top-level CREATE TABLE statements. */
export function publicPostgresTablesCreatedBySql(sql: string): string[] {
  return splitSqlStatements(sql, "postgresql").flatMap((statement) => {
    const name = statement.match(createPostgresTable)?.[1]
    if (!name) return []
    const key = tableKey(name)
    if (!schemaQualifiedTable.test(key)) return [key]
    return key.startsWith("public.") ? [key.slice("public.".length)] : []
  })
}

/** Lists the tables that the CREATE TABLE statements of a migration name, with their schema. */
export function tablesCreatedBySql(sql: string, dialect: DatabaseDialect) {
  return splitSqlStatements(sql, dialect).flatMap((statement) => {
    const name = statement.match(createTable)?.[2]
    if (!name) return []
    const parts = name.match(identifierGlobal) ?? []
    const schema = dialect === "postgresql" && parts.length > 1 ? unquote(parts[0]!) : "public"
    return [{ schema, table: unquote(name) }]
  })
}

const renameTo = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${qualifiedName})\s+RENAME\s+TO\s+(${qualifiedName})`, "i")
const setSchema = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${qualifiedName}\s+SET\s+SCHEMA\b`, "i")
const writeInto = new RegExp(String.raw`^(?:(?:INSERT|REPLACE)(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?(?:\s+ONLY)?)\s+(${qualifiedName})`, "i")
const keepsRows = /^(?:ALTER\s+(?:TABLE|INDEX)|CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+(?:INDEX|VIEW|TRIGGER|TYPE|SEQUENCE|SCHEMA)|CREATE\s+(?:TYPE|SCHEMA|SEQUENCE|EXTENSION)|DELETE|TRUNCATE|PRAGMA|COMMENT\s+ON|SELECT)\b/i
const changesSearchPath = /^(?:SET|RESET|SELECT|DO|CALL|(?:CREATE|DROP|ALTER)\s+SCHEMA|CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?TEMP(?:ORARY)?)\b/i
const sourceTable = new RegExp(String.raw`^\s+(?:ONLY\s+)?(${qualifiedName})(?:\s+(?:AS\s+)?${identifier})?(\s*,)?`, "i")

function readTables(statement: string): string[] | undefined {
  const tables: string[] = []
  for (const keyword of ["FROM", "JOIN", "TABLE"]) {
    for (const index of keywordIndexes(statement, keyword)) {
      const match = statement.slice(index + keyword.length).match(sourceTable)
      if (!match) {
        if (/^\s*\(/.test(statement.slice(index + keyword.length))) continue
        return
      }
      if (match[2]) return
      tables.push(tableKey(match[1]!))
    }
  }
  return tables
}

interface NewTables {
  dialect: DatabaseDialect
  noOlderRows: Set<string>
  fedByTrigger: Set<string>
  inTrigger: boolean
  referencedBy: Map<string, Set<string>>
  deleteOrUpdateTriggers: Set<string>
  unknownTriggerSeen: boolean
  temporaryTableSeen: boolean
  searchPathChanged: boolean
}

function referenceKey(name: string, { dialect }: NewTables): string {
  return dialect === "sqlite" ? unquote(name).toLowerCase() : name
}

function couldAlias(name: string, other: string): boolean {
  return name.match(schemaQualifiedTable)?.[1] === other || other.match(schemaQualifiedTable)?.[1] === name
}

function* possibleReferenceChildren(key: string, { dialect, referencedBy }: NewTables): Iterable<string> {
  yield* referencedBy.get(key) ?? []
  if (dialect === "postgresql") {
    for (const [parent, children] of referencedBy) {
      if (couldAlias(key, parent)) yield* children
    }
  }
}

function trackReferences(statement: string, owner: string, tables: NewTables) {
  const { referencedBy } = tables
  for (const index of keywordIndexes(statement, "REFERENCES")) {
    const match = statement.slice(index + "REFERENCES".length).match(referencedTable)
    if (!match) continue
    const parent = referenceKey(tableKey(match[1]!), tables)
    referencedBy.set(parent, (referencedBy.get(parent) ?? new Set()).add(owner))
  }
}

function renameReferences(from: string, to: string, tables: NewTables) {
  const { referencedBy } = tables
  const oldKey = referenceKey(from, tables)
  const newKey = referenceKey(to, tables)
  const children = [...possibleReferenceChildren(oldKey, tables)]
  if (children.length) {
    referencedBy.set(newKey, new Set([...referencedBy.get(newKey) ?? [], ...children]))
    if (tables.dialect !== "sqlite") referencedBy.delete(oldKey)
  }
  for (const set of referencedBy.values()) {
    if (set.delete(from)) set.add(to)
  }
}

function holdsNoOlderRows(table: string, tables: NewTables, dropped: ReadonlySet<string> | undefined): boolean {
  const visited = new Set<string>()
  const visit = (name: string): boolean => {
    if (visited.has(name)) return true
    visited.add(name)
    const key = referenceKey(name, tables)
    if (dropped && (tables.unknownTriggerSeen || (!dropped.has(key) && tables.deleteOrUpdateTriggers.has(key)))) return false
    return tables.noOlderRows.has(name) && [...possibleReferenceChildren(key, tables)].every(visit)
  }
  return visit(table)
}

const createTrigger = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i
const sqliteTriggerTarget = new RegExp(String.raw`^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?${qualifiedName}\s+(?:(?:BEFORE|AFTER|INSTEAD\s+OF)\s+)?(INSERT|DELETE|UPDATE)(?:\s+OF\s+${identifier}(?:\s*,\s*${identifier})*)?\s+ON\s+(${qualifiedName})(?=\s|$)`, "i")

function feedByTrigger(statement: string, tables: NewTables) {
  const match = statement.match(writeInto)
  if (!match) return
  tables.fedByTrigger.add(tableKey(match[1]!))
  tables.noOlderRows.delete(tableKey(match[1]!))
}

function trackNewTables(statement: string, tables: NewTables) {
  const { noOlderRows } = tables
  if (tables.temporaryTableSeen) return
  if (tables.inTrigger) {
    if (/^END\b/i.test(statement)) tables.inTrigger = false
    else feedByTrigger(statement, tables)
    return
  }
  if (createTrigger.test(statement)) {
    if (tables.dialect === "sqlite") {
      const trigger = statement.match(sqliteTriggerTarget)
      if (!trigger) tables.unknownTriggerSeen = true
      else if (trigger[1]!.toUpperCase() !== "INSERT") tables.deleteOrUpdateTriggers.add(referenceKey(tableKey(trigger[2]!), tables))
    }
    const begin = keywordIndexes(statement, "BEGIN")[0]
    if (begin === undefined) {
      noOlderRows.clear()
      return
    }
    feedByTrigger(statement.slice(begin + "BEGIN".length).trim(), tables)
    tables.inTrigger = true
    return
  }
  const unqualified = (table: string) => tables.dialect === "postgresql" && !schemaQualifiedTable.test(table)
  if (tables.dialect === "postgresql" && changesSearchPath.test(statement)) {
    tables.searchPathChanged = true
    for (const table of noOlderRows) {
      if (unqualified(table)) noOlderRows.delete(table)
    }
  }
  const readsOnlyNewRows = (query = statement) => readTables(query)?.every(table => noOlderRows.has(table)) ?? false
  const forgetUnqualifiedAlias = (table: string) => {
    if (tables.dialect !== "postgresql") return
    const alias = table.match(schemaQualifiedTable)?.[1]
    if (alias !== undefined) noOlderRows.delete(alias)
  }
  const add = (table: string) => {
    if (unqualified(table) && tables.searchPathChanged) return
    if (!tables.fedByTrigger.has(table)) noOlderRows.add(table)
  }
  const releaseDroppedOrRenamedName = (table: string) => {
    forgetUnqualifiedAlias(table)
    if (unqualified(table)) noOlderRows.delete(table)
    else add(table)
  }
  const forget = (table: string) => {
    if (unqualified(table)) noOlderRows.clear()
    else {
      forgetUnqualifiedAlias(table)
      noOlderRows.delete(table)
    }
  }
  let match = statement.match(createTable) ?? statement.match(alterTable)
  if (match) trackReferences(statement, tableKey(match[2] ?? match[1]!), tables)
  match = statement.match(createTable)
  if (match) {
    if (tables.dialect === "sqlite"
      && (/^CREATE\s+TEMP(?:ORARY)?\s+TABLE\b/i.test(statement) || tableKey(match[2]!).toLowerCase().startsWith("temp."))) {
      noOlderRows.clear()
      tables.temporaryTableSeen = true
      return
    }
    if (!match[1]) {
      const table = tableKey(match[2]!)
      const body = statement.slice(match[0].length)
      const dropsAtCommit = tables.dialect === "postgresql" && keywordIndexes(body, "ON")
        .some(index => /^ON\s+COMMIT\s+DROP\b/i.test(body.slice(index)))
      const as = keywordIndexes(body, "AS", "top-level")[0]
      const query = as === undefined ? undefined : body.slice(as + "AS".length)
      forgetUnqualifiedAlias(table)
      const copiesOnlyNewRows = query === undefined || (!/^\s*EXECUTE\b/i.test(query) && readsOnlyNewRows(query))
      if (!dropsAtCommit && copiesOnlyNewRows) add(table)
      else forget(table)
    }
    return
  }
  if ((match = statement.match(renameTo))) {
    const from = tableKey(match[1]!)
    const target = tableKey(match[2]!)
    const schema = from.match(leadingSchema)?.[1]
    const to = schema && !schemaQualifiedTable.test(target) ? `${schema}.${target}` : target
    forgetUnqualifiedAlias(to)
    if (noOlderRows.has(from)) add(to)
    else forget(to)
    releaseDroppedOrRenamedName(from)
    renameReferences(from, to, tables)
    if (tables.deleteOrUpdateTriggers.has(referenceKey(from, tables))) tables.deleteOrUpdateTriggers.add(referenceKey(to, tables))
    return
  }
  if ((match = statement.match(dropTable))) {
    for (const [name] of match[1]!.matchAll(qualifiedNameGlobal)) releaseDroppedOrRenamedName(tableKey(name))
    return
  }
  if ((match = statement.match(writeInto))) {
    if (!readsOnlyNewRows()) forget(tableKey(match[1]!))
    return
  }
  if (setSchema.test(statement) || (/^ALTER\s+TABLE\b/i.test(statement)
    && (hasKeywordOutsideQuotes(statement, "ATTACH") || hasKeywordOutsideQuotes(statement, "INHERIT")))) noOlderRows.clear()
  if (!keepsRows.test(statement)) noOlderRows.clear()
}

function createNewTables(dialect: DatabaseDialect): NewTables {
  return { deleteOrUpdateTriggers: new Set(), dialect, fedByTrigger: new Set(), inTrigger: false, noOlderRows: new Set(), referencedBy: new Map(), searchPathChanged: false, temporaryTableSeen: false, unknownTriggerSeen: false }
}

function keepsDataLoss(statement: string, loss: DataLossStatement, tables: NewTables): boolean {
  const dropping = statement.match(dropTable)?.[1]
  const dropped = dropping || deleteFrom.test(statement)
    ? new Set([...dropping?.matchAll(qualifiedNameGlobal) ?? []].map(([name]) => referenceKey(tableKey(name), tables)))
    : undefined
  return !loss.tables?.length || !loss.tables.every(table => holdsNoOlderRows(table, tables, dropped))
}

/**
 * Removes the data loss on tables that an earlier statement of the same run created or dropped, because those tables
 * hold no rows from before the run. `migrations` are the pending migrations in the order they run. A table that gets
 * rows copied from an older table, like a SQLite rebuild of an existing table, keeps its data loss. So does a table that
 * a table with older rows references with a foreign key that this run declares, because a drop runs its ON DELETE
 * action. SQLite triggers on affected tables can also change older rows. A foreign key from before the run counts
 * when the snapshot lists it, see `findDataLoss()`. An unqualified PostgreSQL name means the table that the run created
 * only while its identity is stable. A qualified statement may affect that same table, but it does not prove that the
 * two spellings name the same table.
 */
export function withoutNewTableDataLoss<T extends DataLossMigration>(migrations: readonly T[], dialect: DatabaseDialect = "sqlite"): T[] {
  const tables = createNewTables(dialect)
  return migrations.map((migration) => {
    const losses = [...migration.dataLoss]
    const dataLoss: DataLossStatement[] = []
    for (const statement of migration.statements.flatMap(part => splitSqlStatements(part, dialect))) {
      if (losses[0]?.statement === statement) {
        const loss = losses.shift()!
        if (keepsDataLoss(statement, loss, tables)) dataLoss.push(loss)
      }
      trackNewTables(statement, tables)
    }
    return { ...migration, dataLoss: [...dataLoss, ...losses] }
  })
}

/**
 * Counts the remaining data-loss statements of `migrations[end]` when `[start..end]` runs as one slice, using
 * pre-split statements so callers like D1 batching do not re-split SQL or allocate intermediate migration objects.
 */
export function trailingDataLossCount(
  migrations: ReadonlyArray<{ dataLoss: readonly DataLossStatement[], splitStatements: readonly string[] }>,
  start: number,
  end: number,
  dialect: DatabaseDialect = "sqlite",
): number {
  const tables = createNewTables(dialect)
  for (let index = start; index < end; index++) {
    const statements = migrations[index]!.splitStatements
    for (let s = 0; s < statements.length; s++) trackNewTables(statements[s]!, tables)
  }
  const target = migrations[end]!
  const targetLosses = target.dataLoss
  let lossCursor = 0
  let kept = 0
  const statements = target.splitStatements
  for (let s = 0; s < statements.length; s++) {
    const statement = statements[s]!
    if (lossCursor < targetLosses.length && targetLosses[lossCursor]!.statement === statement) {
      if (keepsDataLoss(statement, targetLosses[lossCursor]!, tables)) kept++
      lossCursor++
    }
    trackNewTables(statement, tables)
  }
  return kept + (targetLosses.length - lossCursor)
}

/** Groups pending SQLite migrations into minimal D1 batches that preserve each migration's data-loss suppression. */
export function batchD1Files<T extends DataLossMigration>(pending: readonly T[], checked: readonly T[]): T[][] {
  let prepared: Array<{ dataLoss: readonly DataLossStatement[], splitStatements: readonly string[] }> | undefined
  const getPrepared = () => prepared ??= pending.map(file => ({
    dataLoss: file.dataLoss,
    splitStatements: file.statements.flatMap(part => splitSqlStatements(part, "sqlite")),
  }))
  const lossesFrom = (start: number, end: number) => trailingDataLossCount(getPrepared(), start, end, "sqlite")
  let hasReferences: boolean | undefined
  const starts = pending.map((file, end) => {
    if (file.dataLoss.length === 0) return end
    const losses = checked[end]!.dataLoss.length
    if (lossesFrom(end, end) === losses) return end
    hasReferences ??= getPrepared().some(migration => migration.splitStatements.some(statement => /\bREFERENCES\b/i.test(statement)))
    if (hasReferences) {
      let start = end - 1
      while (start > 0 && lossesFrom(start, end) !== losses) start--
      return start
    }
    let low = 0
    let high = end - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (lossesFrom(mid, end) === losses) low = mid
      else high = mid - 1
    }
    return low
  })
  const batches: T[][] = []
  let end = pending.length
  let reach = end
  for (let index = pending.length - 1; index >= 0; index--) {
    reach = Math.min(reach, starts[index]!)
    if (reach < index) continue
    batches.unshift(pending.slice(index, end))
    end = index
  }
  return batches
}
