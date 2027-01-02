import { sql } from "drizzle-orm"
import { customType, foreignKey as sqliteForeignKey, index, integer, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core"

import { buildTables } from "./schema-build.ts"
import { resolveAuthTableSpecs } from "./table-specs.ts"

import type { $Type, BuildColumns, ColumnBuilderBase, IsPrimaryKey } from "drizzle-orm"
import type { SQLiteBooleanBuilder, SQLiteColumn, SQLiteIntegerBuilder, SQLiteTableExtraConfigValue, SQLiteTableWithColumns, SQLiteTextBuilder, SQLiteTextJsonBuilder, SQLiteTimestampBuilder } from "drizzle-orm/sqlite-core"
import type { AuthExistingColumn, AuthExistingTables } from "./existing-tables.ts"
import type { ColumnChain, Dialect, ExistingColumns, FieldData, FieldRequired, HasFieldDefault, InsertDefault, PluginTableFields, PluginTables, SchemaPlugins, SqlName, TableFields, WithColumnConstraints, WithConstraints } from "./schema-build.ts"
import type { AuthCoreTableSpecs, AuthSchemaOptions, AuthTableName } from "./table-specs.ts"

export { authPluginSchemas, authTableSpecs, resolveAuthTableSpecs } from "./table-specs.ts"
export type { AuthCoreModel, AuthCoreTableSpecs, AuthPluginSchemas, AuthSchemaOptions, AuthSchemaPlugin, AuthTableField, AuthTableIndex, AuthTableIndexColumn, AuthTableName, AuthTableSpec } from "./table-specs.ts"

/** A Better Auth table in a SQLite Database (SQLite, libSQL, or Cloudflare D1), with untyped columns. */
export type AuthSqliteTable = SQLiteTableWithColumns<{ name: string, schema: undefined, columns: Record<string, SQLiteColumn>, dialect: "sqlite", isAlias: false }>

type SqliteBuilder<F> = F extends { type: "boolean" } ? SQLiteBooleanBuilder
  : F extends { type: "date" } ? SQLiteTimestampBuilder
    : F extends { type: "number" } ? SQLiteIntegerBuilder
      : F extends { type: "string" } ? SQLiteTextBuilder<[string, ...string[]]>
        : $Type<SQLiteTextJsonBuilder, FieldData<F>>

type WithSqliteConstraints<TBuilder, TField, TColumns, TName extends string> =
  [TColumns] extends [never] ? WithConstraints<TBuilder, TField>
    : [TColumns] extends [Record<TName, infer TColumn extends AuthExistingColumn>]
      ? WithColumnConstraints<TBuilder, [TColumn] extends [{ notNull: true }] ? true : false, InsertDefault<TField, [TColumn] extends [{ default: string }] ? true : false>>
      : WithColumnConstraints<TBuilder, HasFieldDefault<TField> extends true ? FieldRequired<TField> : false, InsertDefault<TField, HasFieldDefault<TField>>>

type SqliteColumns<TFields, TExistingColumns> = { id: IsPrimaryKey<SQLiteTextBuilder<[string, ...string[]]>> } & {
  -readonly [K in keyof TFields]: WithSqliteConstraints<SqliteBuilder<TFields[K]>, TFields[K], TExistingColumns, SqlName<K & string>>
}

/** A SQLite table with a typed column for each field of `TFields`. */
export type AuthSqliteTableOf<TFields, TExistingColumns = never> = SQLiteTableWithColumns<{
  name: string
  schema: undefined
  columns: BuildColumns<string, SqliteColumns<TFields, TExistingColumns>, "sqlite">
  dialect: "sqlite"
  isAlias: false
}>

/** The Better Auth table `TModel` in a SQLite Database, with a typed column for each field. */
export type AuthSqliteCoreTable<TModel extends AuthTableName> = AuthSqliteTableOf<AuthCoreTableSpecs[TModel]["fields"]>

/** The Better Auth tables for SQLite, libSQL, and Cloudflare D1. Auth adds them to the app Database. */
export type AuthSqliteSchema = { readonly [TModel in AuthTableName]: AuthSqliteCoreTable<TModel> }

/** The Better Auth tables for SQLite, with fields from `TOptions` and constraints from a literal migration snapshot. */
export type AuthSqliteSchemaFor<TOptions extends AuthSchemaOptions, TExisting extends AuthExistingTables | undefined = undefined> =
  & { readonly [TModel in AuthTableName]: AuthSqliteTableOf<TableFields<TOptions, TModel>, ExistingColumns<TExisting, TModel>> }
  & { readonly [TTable in keyof PluginTables<SchemaPlugins<TOptions>>]: AuthSqliteTableOf<PluginTableFields<TOptions, TTable>, ExistingColumns<TExisting, TTable & string>> }

function readSqliteJsonFromEitherAdapter(value: unknown): unknown {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value
  if (typeof parsed !== "string") return parsed
  try {
    const legacy: unknown = JSON.parse(parsed)
    return typeof legacy === "object" && legacy !== null ? legacy : parsed
  }
  catch {
    return parsed
  }
}

const sqliteJson = /* @__PURE__ */ customType<{ data: unknown, driverData: string }>({
  dataType: () => "text",
  toDriver: value => JSON.stringify(value),
  fromDriver: readSqliteJsonFromEitherAdapter,
  fromJson: readSqliteJsonFromEitherAdapter,
})

const sqliteDialect: Dialect<SQLiteColumn, AuthSqliteTable, SQLiteTableExtraConfigValue> = {
  rebuildsConstraints: true,
  column(name, field) {
    const builder = field.type === "boolean"
      ? integer(name, { mode: "boolean" })
      : field.type === "date"
        ? integer(name, { mode: "timestamp_ms" })
        : field.type === "number"
          ? integer(name)
          : field.type === "string"
            ? text(name)
            : sqliteJson(name)
    // SAFETY: Every Drizzle SQLite column builder implements the chain methods of ColumnChain.
    return builder as unknown as ColumnChain<SQLiteColumn>
  },
  index(name, unique, [first, ...rest], where) {
    const builder = (unique ? uniqueIndex(name) : index(name)).on(first, ...rest)
    return where ? builder.where(sql.raw(where)) : builder
  },
  unique: (name, [first, ...rest]) => unique(name).on(first, ...rest),
  foreignKey: (name, columns, foreignColumns, actions) => sqliteForeignKey({ name, columns, foreignColumns }).onDelete(actions.onDelete).onUpdate(actions.onUpdate),
  now: /* @__PURE__ */ sql`(cast(unixepoch('subsecond') * 1000 as integer))`,
  nowMs: /* @__PURE__ */ sql`(cast(unixepoch('subsecond') * 1000 as integer))`,
  raw: sqlText => sql.raw(sqlText),
  table(name, columns, extras) {
    // SAFETY: `columns` holds Drizzle SQLite column builders built by `sqliteDialect.column()`.
    const columnMap = { id: text("id").primaryKey(), ...columns } as unknown as Record<string, ColumnBuilderBase>
    // SAFETY: Drizzle passes the table columns to `extras` and returns a SQLiteTableWithColumns matching AuthSqliteTable.
    return sqliteTable(name, columnMap, table => extras(table as unknown as Record<string, SQLiteColumn>)) as unknown as AuthSqliteTable
  },
}

/**
 * The Better Auth tables for SQLite, libSQL, and Cloudflare D1, with the plugins and additional fields of `options`. The
 * Auth Vite plugin writes a module that calls it when the Auth Definition adds fields or imports a plugin of
 * `AuthSchemaPlugin`, or when the Database has some of the tables already. `existing` holds those tables, read from the
 * latest migration: each one keeps the column defaults, unique keys, and foreign keys that only a table rebuild could
 * change, so the migration adds columns and indexes, and does not drop a table that other tables reference. The
 * columns of the plugins and additional fields are typed from the literal of `options`, with constraints from the
 * snapshot literal when present. `schemaNames` reserves database-wide names for new indexes.
 */
export function createAuthSqliteSchema<const TOptions extends AuthSchemaOptions, const TExisting extends AuthExistingTables | undefined = AuthExistingTables | undefined>(options: TOptions, existing?: TExisting, schemaNames?: readonly string[]): AuthSqliteSchemaFor<TOptions, TExisting>
export function createAuthSqliteSchema(options: AuthSchemaOptions, existing?: AuthExistingTables, schemaNames?: readonly string[]): unknown {
  return buildTables(sqliteDialect, resolveAuthTableSpecs(options), existing, schemaNames)
}
