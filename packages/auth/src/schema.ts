import { sql } from "drizzle-orm"
import { bigint as pgBigint, boolean, foreignKey as pgForeignKey, index as pgIndex, integer as pgInteger, jsonb, pgTable, text as pgText, timestamp, unique as pgUnique, uniqueIndex as pgUniqueIndex, uuid } from "drizzle-orm/pg-core"
import { customType, foreignKey as sqliteForeignKey, index, integer, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core"

import { authSqlName, authTableSpecs, resolveAuthTableSpecs } from "./table-specs.ts"

import type { AuthExistingColumn, AuthExistingIndexColumn, AuthExistingTables } from "./existing-tables.ts"
import type { AuthCoreTableSpecs, AuthPluginSchemas, AuthSchemaOptions, AuthSchemaPlugin, AuthTableField, AuthTableIndexColumn, AuthTableName, AuthTableSpec } from "./table-specs.ts"

export { authPluginSchemas, authTableSpecs, resolveAuthTableSpecs } from "./table-specs.ts"
export type { AuthCoreModel, AuthCoreTableSpecs, AuthPluginSchemas, AuthSchemaOptions, AuthSchemaPlugin, AuthTableField, AuthTableIndex, AuthTableIndexColumn, AuthTableName, AuthTableSpec } from "./table-specs.ts"
import type { $Type, BuildColumns, HasDefault, IsPrimaryKey, NotNull, SQL } from "drizzle-orm"
import type { AnyPgColumnBuilder, PgBigInt53Builder, PgBooleanBuilder, PgBuildColumns, PgColumn, PgIntegerBuilder, PgJsonbBuilder, PgTableExtraConfigValue, PgTableWithColumns, PgTextBuilder, PgTimestampBuilder, PgUUIDBuilder } from "drizzle-orm/pg-core"
import type { SQLiteBooleanBuilder, SQLiteColumn, SQLiteIntegerBuilder, SQLiteTableWithColumns, SQLiteTextBuilder, SQLiteTextJsonBuilder, SQLiteTimestampBuilder } from "drizzle-orm/sqlite-core"

interface ColumnChain<TColumn> {
  notNull(): ColumnChain<TColumn>
  unique(name?: string): ColumnChain<TColumn>
  default(value: unknown): ColumnChain<TColumn>
  $onUpdate(update: () => Date): ColumnChain<TColumn>
  references(target: () => TColumn, actions: { onDelete: ForeignKeyAction, onUpdate?: ForeignKeyAction }): ColumnChain<TColumn>
}

type ForeignKeyAction = "cascade" | "no action" | "restrict" | "set default" | "set null"

interface Dialect<TColumn, TTable> {
  column(name: string, field: AuthTableField): ColumnChain<TColumn>
  now: unknown
  nowMs: unknown
  raw(sqlText: string): unknown
  literalDefault?(value: NonNullable<AuthTableField["defaultValue"]>, field: AuthTableField): unknown
  table(name: string, columns: Record<string, ColumnChain<TColumn>>, extras: (table: Record<string, TColumn>) => unknown[]): TTable
  index(name: string, unique: boolean, columns: (TColumn | SQL)[], where?: string): unknown
  unique(name: string | undefined, columns: TColumn[]): unknown
  foreignKey(name: string, columns: TColumn[], foreignColumns: TColumn[], actions: { onDelete: ForeignKeyAction, onUpdate: ForeignKeyAction }): unknown
}

const sameColumns = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((column, index) => column === right[index])

const normalizeSql = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase()

const sameIndexColumn = (left: AuthExistingIndexColumn, right: AuthExistingIndexColumn) =>
  typeof left === "string"
    ? typeof right === "string" && left === right
    : typeof right !== "string" && normalizeSql(left.expression) === normalizeSql(right.expression)

const sameIndexColumns = (left: readonly AuthExistingIndexColumn[], right: readonly AuthExistingIndexColumn[]) =>
  left.length === right.length && left.every((column, index) => sameIndexColumn(column, right[index]!))

const sameWhere = (left: string | undefined, right: string | undefined) =>
  left === undefined ? right === undefined : right !== undefined && normalizeSql(left) === normalizeSql(right)

const foreignKeyAction = (action: string) => action.toLowerCase() as ForeignKeyAction

function buildTables<TColumn, TTable>(dialect: Dialect<TColumn, TTable>, specs: Readonly<Record<string, AuthTableSpec>>, existing?: AuthExistingTables, schemaNames: readonly string[] = []): Record<string, TTable> {
  const tables: Record<string, TTable> = {}
  const tableColumns = (model: string): Record<string, TColumn> => {
    // SAFETY: Drizzle tables expose their columns as properties named by the column keys.
    return tables[model] as Record<string, TColumn>
  }
  const modelBySqlName = new Map(Object.keys(specs).map(model => [authSqlName(model), model]))
  const sqliteNameKey = (name: string) => name.replace(/[A-Z]/g, letter => letter.toLowerCase())
  const usedNames = new Set([...schemaNames, ...modelBySqlName.keys()].map(sqliteNameKey))
  for (const table of Object.values(existing ?? {})) {
    for (const index of table.indexes) usedNames.add(sqliteNameKey(index.name))
  }
  for (const [model, spec] of Object.entries(specs)) {
    const current = existing && Object.hasOwn(existing, authSqlName(model)) ? existing[authSqlName(model)] : undefined
    const columns: Record<string, ColumnChain<TColumn>> = {}
    const indexed: { name: string, unique: boolean, columns: readonly AuthTableIndexColumn[], where?: string }[] = []
    const foreignKeys: { name: string, fields: readonly string[], model: string, foreignFields: readonly string[], onDelete: ForeignKeyAction, onUpdate: ForeignKeyAction }[] = []
    const indexName = (fields: readonly AuthTableIndexColumn[], unique: boolean, name: string, where?: string) => {
      const sqlColumns = fields.map(column => typeof column === "string" ? authSqlName(column) : column)
      const match = current?.indexes.find(entry => sameWhere(entry.where, where) && entry.unique === unique && sameIndexColumns(entry.columns, sqlColumns))
      if (match) return match.name
      while (usedNames.has(sqliteNameKey(name))) name += "_full"
      usedNames.add(sqliteNameKey(name))
      return name
    }
    for (const [key, field] of Object.entries(spec.fields)) {
      const name = authSqlName(key)
      const column = current && Object.hasOwn(current.columns, name) ? current.columns[name] : undefined
      let builder = dialect.column(name, field)
      if (column) {
        if (column.default !== undefined) builder = builder.default(dialect.raw(column.default))
      }
      else if (field.defaultValue !== undefined && !(current && field.unique && !field.required)) {
        const value = field.defaultValue
        builder = builder.default(value === "now" && field.type !== "string"
          ? field.type === "number" ? dialect.nowMs : dialect.now
          : dialect.literalDefault?.(value, field) ?? value)
      }
      if (field.onUpdate) builder = builder.$onUpdate(() => new Date())
      if (column ? column.notNull : field.required && (!current || field.defaultValue !== undefined)) builder = builder.notNull()
      if (field.unique) {
        if (!current) builder = builder.unique()
        else if (!field.index && !current.uniques.some(entry => sameColumns(entry.columns, [name]))) indexed.push({ name: indexName([key], true, `${model}_${key}_uidx`), unique: true, columns: [key] })
      }
      const reference = field.references
      if (reference) {
        const foreignKey = current?.foreignKeys.find(entry => sameColumns(entry.columns, [name]))
        const sameTarget = foreignKey?.tableTo === authSqlName(reference.model) && sameColumns(foreignKey.columnsTo, [authSqlName(reference.field)])
        if (!current || (foreignKey && !sameTarget)) {
          builder = builder.references(() => tableColumns(reference.model)[reference.field]!, { onDelete: reference.onDelete ?? "cascade" })
        }
        else if (foreignKey?.name) {
          foreignKeys.push({ name: foreignKey.name, fields: [key], model: reference.model, foreignFields: [reference.field], onDelete: foreignKeyAction(foreignKey.onDelete), onUpdate: foreignKeyAction(foreignKey.onUpdate) })
        }
        else if (foreignKey) {
          builder = builder.references(() => tableColumns(reference.model)[reference.field]!, { onDelete: foreignKeyAction(foreignKey.onDelete), onUpdate: foreignKeyAction(foreignKey.onUpdate) })
        }
      }
      if (field.index) indexed.push({ name: indexName([key], Boolean(field.unique), `${model}_${key}_${field.unique ? "uidx" : "idx"}`), unique: Boolean(field.unique), columns: [key] })
      columns[key] = builder
    }
    for (const fields of spec.unique ?? []) indexed.unshift({ name: indexName(fields, true, `${model}_${fields.join("_")}_uidx`), unique: true, columns: fields })
    for (const extra of spec.indexes ?? []) indexed.push({ name: indexName(extra.columns, false, extra.name, extra.where), unique: false, columns: extra.columns, where: extra.where })
    const fieldOf = (column: string) => column === "id" ? "id" : Object.keys(spec.fields).find(key => authSqlName(key) === column)
    for (const index of current?.indexes ?? []) {
      const indexColumns = index.columns.map(column => typeof column === "string" ? fieldOf(column) : column)
      if (indexed.some(entry => entry.name === index.name) || !indexColumns.every(column => column !== undefined)) continue
      indexed.push({ name: index.name, unique: index.unique, columns: indexColumns, where: index.where })
    }
    for (const foreignKey of current?.foreignKeys ?? []) {
      const fields = foreignKey.columns.map(fieldOf)
      const target = modelBySqlName.get(foreignKey.tableTo)
      const targetSpec = target ? specs[target] : undefined
      const foreignFields = foreignKey.columnsTo.map(column => column === "id" ? "id" : Object.keys(targetSpec?.fields ?? {}).find(key => authSqlName(key) === column))
      if (!target || fields.some(field => !field) || foreignFields.some(field => !field)) continue
      if (fields.length === 1 && spec.fields[fields[0]!]?.references) continue
      foreignKeys.push({ name: foreignKey.name ?? `${authSqlName(model)}_${foreignKey.columns.join("_")}_${foreignKey.tableTo}_${foreignKey.columnsTo.join("_")}_fk`, fields: fields as string[], model: target, foreignFields: foreignFields as string[], onDelete: foreignKeyAction(foreignKey.onDelete), onUpdate: foreignKeyAction(foreignKey.onUpdate) })
    }
    tables[model] = dialect.table(authSqlName(model), columns, table => [
      ...indexed.map(entry => dialect.index(entry.name, entry.unique, entry.columns.map(column => typeof column === "string" ? table[column]! : sql.raw(column.expression)), entry.where)),
      ...(current?.uniques ?? []).flatMap(entry => {
        const fields = entry.columns.map(fieldOf)
        if (!fields.every(field => field !== undefined)) return []
        return [dialect.unique(entry.name, fields.map(field => table[field]!))]
      }),
      ...foreignKeys.map(entry => dialect.foreignKey(entry.name, entry.fields.map(field => table[field]!), entry.foreignFields.map(field => tableColumns(entry.model)[field]!), entry)),
    ])
  }
  return tables
}

/** A Better Auth table in a SQLite Database (SQLite, libSQL, or Cloudflare D1), with untyped columns. */
export type AuthSqliteTable = SQLiteTableWithColumns<{ name: string, schema: undefined, columns: Record<string, SQLiteColumn>, dialect: "sqlite", isAlias: false }>

/** A Better Auth table in a Postgres Database, with untyped columns. */
export type AuthPostgresTable = PgTableWithColumns<{ name: string, schema: undefined, columns: Record<string, PgColumn>, dialect: "pg", isAlias: false }>

type FieldData<F> = F extends { type: "boolean" } ? boolean
  : F extends { type: "date" } ? Date
    : F extends { type: "number" } ? number
      : F extends { type: "string" } ? string
        : F extends { type: "string[]" } ? string[]
          : F extends { type: "number[]" } ? number[]
            : unknown

type WithDefault<TBuilder, TDefault extends boolean> = TDefault extends true ? HasDefault<TBuilder> : TBuilder
type WithColumnConstraints<TBuilder, TRequired extends boolean, TDefault extends boolean> = TRequired extends true
  ? NotNull<WithDefault<TBuilder, TDefault>>
  : WithDefault<TBuilder, TDefault>

type HasValue<TValue> = undefined extends TValue ? false : true
type FieldDefault<TField> = TField extends { defaultValue: infer TValue } ? HasValue<TValue> : false
type HasFieldDefault<TField> = false extends FieldDefault<TField> ? false : true
type InsertDefault<TField, TDefault extends boolean> = [TField] extends [{ onUpdate: true }] ? true : TDefault
type FieldRequired<TField> = [TField] extends [{ required: true }] ? true : false

type WithConstraints<TBuilder, TField> = WithColumnConstraints<TBuilder, FieldRequired<TField>, InsertDefault<TField, HasFieldDefault<TField>>>

type SqliteBuilder<F> = F extends { type: "boolean" } ? SQLiteBooleanBuilder
  : F extends { type: "date" } ? SQLiteTimestampBuilder
    : F extends { type: "number" } ? SQLiteIntegerBuilder
      : F extends { type: "string" } ? SQLiteTextBuilder<[string, ...string[]]>
        : $Type<SQLiteTextJsonBuilder, FieldData<F>>

type PostgresBuilder<F, TUuidIds extends boolean> = F extends { type: "boolean" } ? PgBooleanBuilder
  : F extends { type: "date" } ? PgTimestampBuilder
    : F extends { type: "number" } ? F extends { bigint: true } ? PgBigInt53Builder : PgIntegerBuilder
      : F extends { type: "string" } ? [TUuidIds, F] extends [true, { references: { field: "id" } }] ? PgUUIDBuilder : PgTextBuilder
        : F extends { type: "json" } ? PgJsonbBuilder
          : $Type<PgTextBuilder, FieldData<F>>

type WithSqliteConstraints<TBuilder, TField, TColumns, TName extends string> =
  [TColumns] extends [never] ? WithConstraints<TBuilder, TField>
    : [TColumns] extends [Record<TName, infer TColumn extends AuthExistingColumn>]
      ? WithColumnConstraints<TBuilder, [TColumn] extends [{ notNull: true }] ? true : false, InsertDefault<TField, [TColumn] extends [{ default: string }] ? true : false>>
      : WithColumnConstraints<TBuilder, HasFieldDefault<TField> extends true ? FieldRequired<TField> : false, InsertDefault<TField, HasFieldDefault<TField>>>

type SqliteColumns<TFields, TExistingColumns> = { id: IsPrimaryKey<SQLiteTextBuilder<[string, ...string[]]>> } & {
  -readonly [K in keyof TFields]: WithSqliteConstraints<SqliteBuilder<TFields[K]>, TFields[K], TExistingColumns, SqlName<K & string>>
}

type PostgresColumns<TFields, TUuidIds extends boolean> = { id: TUuidIds extends true ? HasDefault<IsPrimaryKey<PgUUIDBuilder>> : IsPrimaryKey<PgTextBuilder> }
  & { -readonly [K in keyof TFields]: WithConstraints<PostgresBuilder<TFields[K], TUuidIds>, TFields[K]> }

/** A SQLite table with a typed column for each field of `TFields`. */
export type AuthSqliteTableOf<TFields, TExistingColumns = never> = SQLiteTableWithColumns<{
  name: string
  schema: undefined
  columns: BuildColumns<string, SqliteColumns<TFields, TExistingColumns>, "sqlite">
  dialect: "sqlite"
  isAlias: false
}>

/** A Postgres table with a typed column for each field of `TFields`. `TUuidIds` types the `uuid` IDs and references. */
export type AuthPostgresTableOf<TFields, TUuidIds extends boolean = false> = PgTableWithColumns<{
  name: string
  schema: undefined
  columns: PgBuildColumns<string, PostgresColumns<TFields, TUuidIds>>
  dialect: "pg"
  isAlias: false
}>

/** The Better Auth table `TModel` in a SQLite Database, with a typed column for each field. */
export type AuthSqliteCoreTable<TModel extends AuthTableName> = AuthSqliteTableOf<AuthCoreTableSpecs[TModel]["fields"]>

/** The Better Auth table `TModel` in a Postgres Database, with a typed column for each field. */
export type AuthPostgresCoreTable<TModel extends AuthTableName> = AuthPostgresTableOf<AuthCoreTableSpecs[TModel]["fields"]>

/** The Better Auth tables for SQLite, libSQL, and Cloudflare D1. Auth adds them to the app Database. */
export type AuthSqliteSchema = { readonly [TModel in AuthTableName]: AuthSqliteCoreTable<TModel> }

/** The Better Auth tables for Postgres. Auth adds them to the app Database. */
export type AuthPostgresSchema = { readonly [TModel in AuthTableName]: AuthPostgresCoreTable<TModel> }

type MergeFields<TUnion> = { [K in TUnion extends unknown ? keyof TUnion : never]: TUnion extends { readonly [P in K]: infer TField } ? TField : never }

type Prefer<TFirst, TSecond> = TFirst & Omit<TSecond, keyof TFirst>

type HasPlugin<TPlugins, TPlugin> = TPlugins extends readonly [infer TFirst, ...infer TRest]
  ? [TFirst] extends [TPlugin] ? true : HasPlugin<TRest, TPlugin>
  : TPlugins extends readonly [...infer TRest, infer TLast]
    ? [TLast] extends [TPlugin] ? true : HasPlugin<TRest, TPlugin>
    : false

type SchemaPlugins<TOptions> = [TOptions] extends [{ plugins: infer TPlugins }]
  ? { [P in AuthSchemaPlugin]: false extends HasPlugin<TPlugins, P> ? never : P }[AuthSchemaPlugin]
  : never

type PluginFields<TPlugin extends AuthSchemaPlugin, TModel extends string> = TPlugin extends unknown
  ? AuthPluginSchemas[TPlugin] extends { fields: { readonly [K in TModel]: infer TFields } } ? TFields : never
  : never

type PluginTables<TPlugin extends AuthSchemaPlugin> = MergeFields<TPlugin extends unknown
  ? AuthPluginSchemas[TPlugin] extends { tables: infer TTables } ? TTables : never
  : never>

type GuaranteedFieldKeys<TFields, TKey = keyof TFields> = TKey extends keyof TFields
  ? string extends TKey ? never : [TFields] extends [Record<TKey, AuthTableField>] ? TKey : never
  : never

type AdditionalFields<TOptions, TModel extends string> = [TOptions] extends [{ additionalFields: { readonly [K in TModel]: infer TFields } }]
  ? Pick<TFields, GuaranteedFieldKeys<TFields>>
  : {}

type TableFields<TOptions, TModel extends AuthTableName> = Prefer<
  Prefer<AuthCoreTableSpecs[TModel]["fields"], MergeFields<PluginFields<SchemaPlugins<TOptions>, TModel>>>,
  AdditionalFields<TOptions, TModel>
>

type PluginTableFields<TOptions, TTable extends keyof PluginTables<SchemaPlugins<TOptions>>> =
  PluginTables<SchemaPlugins<TOptions>>[TTable] extends { fields: infer TFields } ? Prefer<TFields, AdditionalFields<TOptions, TTable & string>> : never

type UuidIds<TOptions> = [TOptions] extends [{ generateId: "uuid" }] ? true : false

type Lower = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m" | "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x" | "y" | "z"
type Upper = Uppercase<Lower>
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"

type SqlName<TName extends string, TPrevious extends string = "", TResult extends string = ""> =
  TName extends `${infer TChar}${infer TRest}`
    ? SqlName<TRest, TChar, `${TResult}${TChar extends Upper
      ? TPrevious extends Lower | Digit ? "_" : TPrevious extends Upper ? TRest extends `${Lower}${string}` ? "_" : "" : ""
      : ""}${Lowercase<TChar>}`>
    : TResult

type ExistingColumns<TExisting, TModel extends string> =
  [TExisting] extends [Record<SqlName<TModel>, { columns: infer TColumns }>] ? TColumns : never

/** The Better Auth tables for SQLite, with fields from `TOptions` and constraints from a literal migration snapshot. */
export type AuthSqliteSchemaFor<TOptions extends AuthSchemaOptions, TExisting extends AuthExistingTables | undefined = undefined> =
  & { readonly [TModel in AuthTableName]: AuthSqliteTableOf<TableFields<TOptions, TModel>, ExistingColumns<TExisting, TModel>> }
  & { readonly [TTable in keyof PluginTables<SchemaPlugins<TOptions>>]: AuthSqliteTableOf<PluginTableFields<TOptions, TTable>, ExistingColumns<TExisting, TTable & string>> }

/** The Better Auth tables for Postgres, with the plugin tables and the plugin and additional columns of `TOptions`. */
export type AuthPostgresSchemaFor<TOptions extends AuthSchemaOptions> =
  & { readonly [TModel in AuthTableName]: AuthPostgresTableOf<TableFields<TOptions, TModel>, UuidIds<TOptions>> }
  & { readonly [TTable in keyof PluginTables<SchemaPlugins<TOptions>>]: AuthPostgresTableOf<PluginTableFields<TOptions, TTable>, UuidIds<TOptions>> }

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

const sqliteJson = customType<{ data: unknown, driverData: string }>({
  dataType: () => "text",
  toDriver: value => JSON.stringify(value),
  fromDriver: readSqliteJsonFromEitherAdapter,
  fromJson: readSqliteJsonFromEitherAdapter,
})

// SAFETY: Every Drizzle column builder has the chain methods; the casts give the two dialects one builder type.
const sqliteDialect: Dialect<SQLiteColumn, AuthSqliteTable> = {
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
    return builder as unknown as ColumnChain<SQLiteColumn>
  },
  index(name, unique, [first, ...rest], where) {
    const builder = (unique ? uniqueIndex(name) : index(name)).on(first!, ...rest)
    return where ? builder.where(sql.raw(where)) : builder
  },
  unique: (name, [first, ...rest]) => unique(name).on(first!, ...rest),
  foreignKey: (name, columns, foreignColumns, actions) => sqliteForeignKey({ name, columns: columns as [SQLiteColumn, ...SQLiteColumn[]], foreignColumns: foreignColumns as [SQLiteColumn, ...SQLiteColumn[]] }).onDelete(actions.onDelete).onUpdate(actions.onUpdate),
  now: sql`(cast(unixepoch('subsecond') * 1000 as integer))`,
  nowMs: sql`(cast(unixepoch('subsecond') * 1000 as integer))`,
  raw: sqlText => sql.raw(sqlText),
  // SAFETY: Drizzle builds columns from runtime specs; the shared dialect erases builder types and schema tests verify the resulting tables.
  table: (name, columns, extras) => sqliteTable(name, { id: text("id").primaryKey(), ...columns } as never, table => extras(table as unknown as Record<string, SQLiteColumn>) as never) as unknown as AuthSqliteTable,
}

function postgresLiteralDefault(value: NonNullable<AuthTableField["defaultValue"]>, field: AuthTableField) {
  if (field.type !== "string[]" || !Array.isArray(value) || !value.every(item => typeof item === "string")) return value
  const elements = value.map(element => `E'${element.replaceAll("\\", "\\\\").replaceAll("'", "''").replaceAll("\n", "\\n").replaceAll("\r", "\\r")}'`)
  return sql.raw(`ARRAY[${elements.join(", ")}]::text[]`)
}

const postgresDialect = (uuidIds: boolean): Dialect<PgColumn, AuthPostgresTable> => ({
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
    return builder as unknown as ColumnChain<PgColumn>
  },
  index(name, unique, [first, ...rest], where) {
    const builder = (unique ? pgUniqueIndex(name) : pgIndex(name)).on(first!, ...rest)
    return where ? builder.where(sql.raw(where)) : builder
  },
  unique: (name, [first, ...rest]) => pgUnique(name).on(first!, ...rest),
  // SAFETY: Each reference maps its local and target fields to matching nonempty column lists.
  foreignKey: (name, columns, foreignColumns, actions) => pgForeignKey({ name, columns: columns as [PgColumn, ...PgColumn[]], foreignColumns: foreignColumns as [PgColumn, ...PgColumn[]] }).onDelete(actions.onDelete).onUpdate(actions.onUpdate),
  now: sql`now()`,
  nowMs: sql`(extract(epoch from now()) * 1000)::bigint`,
  raw: sqlText => sql.raw(sqlText),
  literalDefault: postgresLiteralDefault,
  // SAFETY: The dialect supplies PostgreSQL builders and extras for the same dynamically named columns.
  table: (name, columns, extras) => pgTable(name, { id: uuidIds ? uuid("id").defaultRandom().primaryKey() : pgText("id").primaryKey(), ...columns } as Record<string, AnyPgColumnBuilder>, table => extras(table) as PgTableExtraConfigValue[]),
})

declare global {
  namespace ViteHub {
    interface AuthRegistry {}
  }
}

type RegisteredAuthSchema<TExport extends string, TCore> = ViteHub.AuthRegistry extends { schema: { readonly [K in TExport]: infer TSchema } } ? TSchema : TCore

// SAFETY: `buildTables()` builds each table of `authTableSpecs` with the columns that `AuthSqliteSchema` types.
export const authSqliteSchema: RegisteredAuthSchema<"authSqliteSchema", AuthSqliteSchema> = buildTables(sqliteDialect, authTableSpecs) as unknown as RegisteredAuthSchema<"authSqliteSchema", AuthSqliteSchema>

// SAFETY: `buildTables()` builds each table of `authTableSpecs` with the columns that `AuthPostgresSchema` types.
export const authPostgresSchema: RegisteredAuthSchema<"authPostgresSchema", AuthPostgresSchema> = buildTables(postgresDialect(false), authTableSpecs) as unknown as RegisteredAuthSchema<"authPostgresSchema", AuthPostgresSchema>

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

/**
 * The Better Auth tables for Postgres, with the plugins and additional fields of `options`, typed from its literal. With
 * `generateId: "uuid"`, each `id` is `uuid` with a `gen_random_uuid()` default, and each column that references one is `uuid`.
 */
export function createAuthPostgresSchema<const TOptions extends AuthSchemaOptions>(options: TOptions): AuthPostgresSchemaFor<TOptions> {
  // SAFETY: `resolveAuthTableSpecs()` builds the tables and fields that `AuthPostgresSchemaFor` reads from the same options.
  return buildTables(postgresDialect(options.generateId === "uuid"), resolveAuthTableSpecs(options)) as unknown as AuthPostgresSchemaFor<TOptions>
}
