import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isRecord } from "@vite-hub/internal/object"

export interface AuthExistingColumn {
  notNull: boolean
  /** The SQL text of the column default, such as `'member'` or `(cast(unixepoch('subsecond') * 1000 as integer))`. */
  default?: string
}

export type AuthExistingIndexColumn = string | { readonly expression: string }

export interface AuthExistingIndex {
  name: string
  columns: readonly AuthExistingIndexColumn[]
  unique: boolean
  where?: string
}

export interface AuthExistingForeignKey {
  /** The name, when the schema named the foreign key. Drizzle Kit derives the others from the columns. */
  name?: string
  columns: readonly string[]
  tableTo: string
  columnsTo: readonly string[]
  onDelete: string
  onUpdate: string
}

export interface AuthExistingUnique {
  name?: string
  columns: readonly string[]
}

/** One table of the snapshot, by SQL column name. */
export interface AuthExistingTable {
  columns: Readonly<Record<string, AuthExistingColumn>>
  indexes: readonly AuthExistingIndex[]
  uniques: readonly AuthExistingUnique[]
  foreignKeys: readonly AuthExistingForeignKey[]
}

/** The existing tables, by SQL table name. */
export type AuthExistingTables = Readonly<Record<string, AuthExistingTable>>

export interface AuthExistingSnapshot {
  tables: AuthExistingTables
  schemaNames: readonly string[]
}

interface SnapshotEntity {
  entityType?: unknown
  table?: unknown
  name?: unknown
  notNull?: unknown
  default?: unknown
  columns?: unknown
  isUnique?: unknown
  where?: unknown
  tableTo?: unknown
  columnsTo?: unknown
  onDelete?: unknown
  onUpdate?: unknown
  nameExplicit?: unknown
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

function latestSnapshot(migrationsDir: string): SnapshotEntity[] | undefined {
  if (!existsSync(migrationsDir)) return
  const folders = readdirSync(migrationsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(migrationsDir, entry.name, "snapshot.json")))
    .map(entry => entry.name)
    .sort()
  const latest = folders.at(-1)
  if (!latest) return
  const snapshot: unknown = JSON.parse(readFileSync(join(migrationsDir, latest, "snapshot.json"), "utf8"))
  if (!isRecord(snapshot) || snapshot.dialect !== "sqlite" || !Array.isArray(snapshot.ddl)) return
  return snapshot.ddl.filter(isRecord)
}

/**
 * Reads the requested Auth tables and all names sharing SQLite's index namespace from the latest migration snapshot.
 * Returns `undefined` when the folder has no SQLite snapshot.
 */
export function readAuthExistingSnapshot(migrationsDir: string, tableNames: readonly string[]): AuthExistingSnapshot | undefined {
  const ddl = latestSnapshot(migrationsDir)
  if (!ddl) return
  const wanted = new Set(tableNames)
  const tables: Record<string, { columns: Record<string, AuthExistingColumn>, indexes: AuthExistingIndex[], uniques: AuthExistingUnique[], foreignKeys: AuthExistingForeignKey[] }> = {}
  const schemaNames = new Set<string>()
  for (const entity of ddl) {
    if (typeof entity.name !== "string") continue
    if (entity.entityType === "tables" || entity.entityType === "views" || entity.entityType === "indexes") schemaNames.add(entity.name)
    if (entity.entityType === "tables" && wanted.has(entity.name)) tables[entity.name] = { columns: {}, indexes: [], uniques: [], foreignKeys: [] }
  }
  for (const entity of ddl) {
    if (typeof entity.table !== "string" || typeof entity.name !== "string" || !Object.hasOwn(tables, entity.table)) continue
    const target = tables[entity.table]!
    if (entity.entityType === "columns") {
      target.columns[entity.name] = { notNull: entity.notNull === true, ...(typeof entity.default === "string" ? { default: entity.default } : {}) }
    }
    else if (entity.entityType === "indexes" && Array.isArray(entity.columns)) {
      const columns: AuthExistingIndexColumn[] = []
      let valid = true
      for (const column of entity.columns) {
        if (!isRecord(column) || typeof column.value !== "string") {
          valid = false
          break
        }
        columns.push(column.isExpression === true ? { expression: column.value } : column.value)
      }
      if (!valid || !columns.length) continue
      target.indexes.push({
        name: entity.name,
        columns,
        unique: entity.isUnique === true,
        ...(typeof entity.where === "string" ? { where: entity.where } : {}),
      })
    }
    else if (entity.entityType === "uniques") {
      target.uniques.push({ ...(entity.nameExplicit === true ? { name: entity.name } : {}), columns: strings(entity.columns) })
    }
    else if (entity.entityType === "fks" && typeof entity.tableTo === "string") {
      target.foreignKeys.push({
        ...(entity.nameExplicit === true ? { name: entity.name } : {}),
        columns: strings(entity.columns),
        tableTo: entity.tableTo,
        columnsTo: strings(entity.columnsTo),
        onDelete: typeof entity.onDelete === "string" ? entity.onDelete : "NO ACTION",
        onUpdate: typeof entity.onUpdate === "string" ? entity.onUpdate : "NO ACTION",
      })
    }
  }
  return { tables, schemaNames: [...schemaNames].sort() }
}
