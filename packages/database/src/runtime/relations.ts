import { extractTablesFromSchema } from "drizzle-orm"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

import type { AnyRelations, RelationsRecord, Schema, TableRelationalConfig } from "drizzle-orm"

/**
 * Builds the relations of one Database from its merged schema and the relations of each part, lowest precedence first.
 * Every table of the schema gets an entry, so `db.query.<table>` reads it. The relation fields of a table merge across
 * parts, and a later part wins a field name, as a later Nuxt layer wins a table key. `contributed` holds the schema
 * objects that plugins add, so the error for a relation that holds a copy of such a table names the plugin tables.
 */
export function mergeDatabaseRelations(
  database: string,
  schema: Record<string, unknown>,
  parts: readonly (AnyRelations | undefined)[],
  contributed: readonly Record<string, unknown>[] = [],
): AnyRelations {
  const tables: Schema = extractTablesFromSchema(schema)
  const merged: Record<string, TableRelationalConfig & { relations: RelationsRecord }> = {}
  for (const [name, table] of Object.entries(tables)) {
    merged[name] = { name, relations: {}, table }
  }
  for (const part of parts) {
    for (const [name, config] of Object.entries(part ?? {})) {
      if (!Object.keys(config.relations).length) continue
      const entry = merged[name]
      if (!entry) throw databaseErrorDiagnostics.DATABASE_INVALID_RELATIONS({ database, reason: "missing", table: name })
      entry.relations = { ...entry.relations, ...config.relations }
    }
  }
  const contributedTables = new Set(contributed.flatMap(tables => Object.values(tables)))
  const otherObject = (table: string) => contributedTables.has(merged[table]?.table) ? "contributed" : "replaced"
  for (const [name, entry] of Object.entries(merged)) {
    for (const [field, relation] of Object.entries(entry.relations)) {
      if (relation.sourceTable !== entry.table) throw databaseErrorDiagnostics.DATABASE_INVALID_RELATIONS({ database, reason: otherObject(name), table: name })
      const tables: Array<[string, unknown]> = [[relation.targetTableName, relation.targetTable]]
      const throughName = relation.through?.source[0]?._.tableName
      if (throughName !== undefined) tables.push([throughName, relation.throughTable])
      for (const [table, object] of tables) {
        if (object !== merged[table]?.table) {
          throw databaseErrorDiagnostics.DATABASE_INVALID_RELATIONS({ database, field: `${name}.${field}`, reason: merged[table] ? otherObject(table) : "missing", table })
        }
      }
    }
  }
  return merged
}
