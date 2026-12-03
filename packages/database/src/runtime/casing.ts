import { getTableColumns, isTable } from "drizzle-orm"

import type { Column } from "drizzle-orm"
import type { DatabaseCasing } from "../types.ts"

const drizzleExtraConfigColumns = Symbol.for("drizzle:ExtraConfigColumns")

const words = /[\d\p{Ll}\p{Lo}]+|\p{Lu}+(?![\p{Ll}\p{Lo}])|\p{Lu}[\d\p{Ll}\p{Lo}]+/gu

function splitWords(key: string): string[] {
  return key.replace(/['’]/g, "").match(words) ?? []
}

const columnName: Record<DatabaseCasing, (key: string) => string> = {
  camelCase: key => splitWords(key).map((word, index) => index ? word[0]!.toUpperCase() + word.slice(1) : word.toLowerCase()).join(""),
  snake_case: key => splitWords(key).map(word => word.toLowerCase()).join("_"),
}

interface NamedColumn {
  config: { name: string }
  name: string
}

/**
 * Names the columns that `pgTable()` or `sqliteTable()` named after their key, as `snakeCase.table()` or
 * `camelCase.table()` would have named them. Columns with an explicit name, and the columns of a table that sets its
 * own casing, keep their name. Drizzle builds constraint, index, and query SQL from `column.name` when it needs it,
 * so this must run before the first query or `drizzle-kit` run, which the generated schema module ensures.
 */
export function applyDatabaseCasing<TSchema extends Record<string, unknown>>(casing: DatabaseCasing | undefined, schema: TSchema): TSchema {
  if (!casing) return schema
  for (const table of Object.values(schema)) {
    if (!isTable(table)) continue
    const indexAndConstraintColumns = (table as unknown as Record<symbol, Record<string, NamedColumn> | undefined>)[drizzleExtraConfigColumns]
    for (const [key, column] of Object.entries(getTableColumns(table)) as [string, Column & NamedColumn][]) {
      if (!column.keyAsName || column.name !== key) continue
      const name = columnName[casing](key)
      column.name = name
      column.config.name = name
      const indexAndConstraintColumn = indexAndConstraintColumns?.[key]
      if (indexAndConstraintColumn) indexAndConstraintColumn.name = name
    }
  }
  return schema
}
