import { sql } from "drizzle-orm"
import { bigint as pgBigint, boolean, foreignKey as pgForeignKey, index as pgIndex, integer as pgInteger, jsonb, pgTable, text as pgText, timestamp, unique as pgUnique, uniqueIndex as pgUniqueIndex, uuid } from "drizzle-orm/pg-core"

import { buildTables } from "./schema-build.ts"
import { resolveAuthTableSpecs } from "./table-specs.ts"

import type { $Type, HasDefault, IsPrimaryKey } from "drizzle-orm"
import type { AnyPgColumnBuilder, PgBigInt53Builder, PgBooleanBuilder, PgBuildColumns, PgColumn, PgIntegerBuilder, PgJsonbBuilder, PgTableExtraConfigValue, PgTableWithColumns, PgTextBuilder, PgTimestampBuilder, PgUUIDBuilder } from "drizzle-orm/pg-core"
import type { ColumnChain, Dialect, FieldData, PluginTableFields, PluginTables, SchemaPlugins, TableFields, UuidIds, WithConstraints } from "./schema-build.ts"
import type { AuthCoreTableSpecs, AuthSchemaOptions, AuthTableField, AuthTableName } from "./table-specs.ts"

export { authPluginSchemas, authTableSpecs, resolveAuthTableSpecs } from "./table-specs.ts"
export type { AuthCoreModel, AuthCoreTableSpecs, AuthPluginSchemas, AuthSchemaOptions, AuthSchemaPlugin, AuthTableField, AuthTableIndex, AuthTableIndexColumn, AuthTableName, AuthTableSpec } from "./table-specs.ts"

/** A Better Auth table in a Postgres Database, with untyped columns. */
export type AuthPostgresTable = PgTableWithColumns<{ name: string, schema: undefined, columns: Record<string, PgColumn>, dialect: "pg", isAlias: false }>

type PostgresBuilder<F, TUuidIds extends boolean> = F extends { type: "boolean" } ? PgBooleanBuilder
  : F extends { type: "date" } ? PgTimestampBuilder
    : F extends { type: "number" } ? F extends { bigint: true } ? PgBigInt53Builder : PgIntegerBuilder
      : F extends { type: "string" } ? [TUuidIds, F] extends [true, { references: { field: "id" } }] ? PgUUIDBuilder : PgTextBuilder
        : F extends { type: "json" } ? PgJsonbBuilder
          : $Type<PgTextBuilder, FieldData<F>>

type PostgresColumns<TFields, TUuidIds extends boolean> = { id: TUuidIds extends true ? HasDefault<IsPrimaryKey<PgUUIDBuilder>> : IsPrimaryKey<PgTextBuilder> }
  & { -readonly [K in keyof TFields]: WithConstraints<PostgresBuilder<TFields[K], TUuidIds>, TFields[K]> }

/** A Postgres table with a typed column for each field of `TFields`. `TUuidIds` types the `uuid` IDs and references. */
export type AuthPostgresTableOf<TFields, TUuidIds extends boolean = false> = PgTableWithColumns<{
  name: string
  schema: undefined
  columns: PgBuildColumns<string, PostgresColumns<TFields, TUuidIds>>
  dialect: "pg"
  isAlias: false
}>

/** The Better Auth table `TModel` in a Postgres Database, with a typed column for each field. */
export type AuthPostgresCoreTable<TModel extends AuthTableName> = AuthPostgresTableOf<AuthCoreTableSpecs[TModel]["fields"]>

/** The Better Auth tables for Postgres. Auth adds them to the app Database. */
export type AuthPostgresSchema = { readonly [TModel in AuthTableName]: AuthPostgresCoreTable<TModel> }

/** The Better Auth tables for Postgres, with the plugin tables and the plugin and additional columns of `TOptions`. */
export type AuthPostgresSchemaFor<TOptions extends AuthSchemaOptions> =
  & { readonly [TModel in AuthTableName]: AuthPostgresTableOf<TableFields<TOptions, TModel>, UuidIds<TOptions>> }
  & { readonly [TTable in keyof PluginTables<SchemaPlugins<TOptions>>]: AuthPostgresTableOf<PluginTableFields<TOptions, TTable>, UuidIds<TOptions>> }

function postgresLiteralDefault(value: NonNullable<AuthTableField["defaultValue"]>, field: AuthTableField) {
  if (field.type !== "string[]" || !Array.isArray(value) || !value.every(item => typeof item === "string")) return value
  const elements = value.map(element => `E'${element.replaceAll("\\", "\\\\").replaceAll("'", "''").replaceAll("\n", "\\n").replaceAll("\r", "\\r")}'`)
  return sql.raw(`ARRAY[${elements.join(", ")}]::text[]`)
}

const postgresDialect = (uuidIds: boolean): Dialect<PgColumn, AuthPostgresTable, PgTableExtraConfigValue> => ({
  column(name, field) {
    const builder = field.type === "boolean"
      ? boolean(name)
      : field.type === "date"
        ? timestamp(name)
        : field.type === "number"
          ? field.bigint ? pgBigint(name, { mode: "number" }) : pgInteger(name)
          : field.type === "string"
            ? uuidIds && field.references?.field === "id" ? uuid(name) : pgText(name)
            : field.type === "string[]"
              ? pgText(name).array()
              : field.type === "number[]"
                ? (field.bigint ? pgBigint(name, { mode: "number" }) : pgInteger(name)).array()
                : jsonb(name)
    // SAFETY: Every Drizzle Postgres column builder implements the chain methods of ColumnChain.
    return builder as unknown as ColumnChain<PgColumn>
  },
  index(name, unique, columns, where) {
    const builder = (unique ? pgUniqueIndex(name) : pgIndex(name)).on(...columns)
    return where ? builder.where(sql.raw(where)) : builder
  },
  unique: (name, [first, ...rest]) => pgUnique(name).on(first, ...rest),
  foreignKey: (name, columns, foreignColumns, actions) => pgForeignKey({ name, columns, foreignColumns }).onDelete(actions.onDelete).onUpdate(actions.onUpdate),
  now: sql`now()`,
  nowMs: sql`(extract(epoch from now()) * 1000)::bigint`,
  raw: sqlText => sql.raw(sqlText),
  literalDefault: postgresLiteralDefault,
  table(name, columns, extras) {
    // SAFETY: `columns` holds Drizzle Postgres column builders built by `postgresDialect.column()`.
    const columnMap = { id: uuidIds ? uuid("id").defaultRandom().primaryKey() : pgText("id").primaryKey(), ...columns } as unknown as Record<string, AnyPgColumnBuilder>
    // SAFETY: Drizzle passes the table columns to `extras` and returns a PgTableWithColumns matching AuthPostgresTable.
    return pgTable(name, columnMap, table => extras(table as unknown as Record<string, PgColumn>)) as unknown as AuthPostgresTable
  },
})

/**
 * The Better Auth tables for Postgres, with the plugins and additional fields of `options`, typed from its literal. With
 * `generateId: "uuid"`, each `id` is `uuid` with a `gen_random_uuid()` default, and each column that references one is `uuid`.
 */
export function createAuthPostgresSchema<const TOptions extends AuthSchemaOptions>(options: TOptions): AuthPostgresSchemaFor<TOptions> {
  // SAFETY: `resolveAuthTableSpecs()` builds the tables and fields that `AuthPostgresSchemaFor` reads from the same options.
  return buildTables(postgresDialect(options.generateId === "uuid"), resolveAuthTableSpecs(options)) as unknown as AuthPostgresSchemaFor<TOptions>
}
