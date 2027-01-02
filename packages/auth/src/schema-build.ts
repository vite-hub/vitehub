import { sql } from "drizzle-orm"
import { authSqlName } from "./table-specs.ts"

import type { HasDefault, NotNull, SQL } from "drizzle-orm"
import type { AuthExistingIndexColumn, AuthExistingTables } from "./existing-tables.ts"
import type { AuthCoreTableSpecs, AuthPluginSchemas, AuthSchemaPlugin, AuthTableField, AuthTableIndexColumn, AuthTableName, AuthTableSpec } from "./table-specs.ts"

export interface ColumnChain<TColumn> {
  notNull(): ColumnChain<TColumn>
  unique(name?: string): ColumnChain<TColumn>
  default(value: unknown): ColumnChain<TColumn>
  $onUpdate(update: () => Date): ColumnChain<TColumn>
  references(target: () => TColumn, actions: { onDelete: ForeignKeyAction, onUpdate?: ForeignKeyAction }): ColumnChain<TColumn>
}

export type ForeignKeyAction = "cascade" | "no action" | "restrict" | "set default" | "set null"

export interface Dialect<TColumn, TTable, TExtra = unknown> {
  column(name: string, field: AuthTableField): ColumnChain<TColumn>
  now: unknown
  nowMs: unknown
  /** Makes an indexed unique field of a new table unique with its index alone, because this dialect rebuilds a table to add or drop a constraint. */
  rebuildsConstraints?: boolean
  raw(sqlText: string): unknown
  literalDefault?(value: NonNullable<AuthTableField["defaultValue"]>, field: AuthTableField): unknown
  table(name: string, columns: Record<string, ColumnChain<TColumn>>, extras: (table: Record<string, TColumn>) => TExtra[]): TTable
  index(name: string, unique: boolean, columns: [TColumn | SQL, ...(TColumn | SQL)[]], where?: string): TExtra
  unique(name: string | undefined, columns: [TColumn, ...TColumn[]]): TExtra
  foreignKey(name: string, columns: [TColumn, ...TColumn[]], foreignColumns: [TColumn, ...TColumn[]], actions: { onDelete: ForeignKeyAction, onUpdate: ForeignKeyAction }): TExtra
}

const sameColumns = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((column, index) => column === right[index])

const sameColumnSet = (left: readonly AuthExistingIndexColumn[], right: readonly string[]) => left.length === right.length && right.every(column => left.includes(column))

const normalizeSql = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase()

const sameIndexColumn = (left: AuthExistingIndexColumn, right: AuthExistingIndexColumn) =>
  typeof left === "string"
    ? typeof right === "string" && left === right
    : typeof right !== "string" && normalizeSql(left.expression) === normalizeSql(right.expression)

const sameIndexColumns = (left: readonly AuthExistingIndexColumn[], right: readonly AuthExistingIndexColumn[]) =>
  left.length === right.length && left.every((column, index) => sameIndexColumn(column, right[index]!))

const sameWhere = (left: string | undefined, right: string | undefined) =>
  left === undefined ? right === undefined : right !== undefined && normalizeSql(left) === normalizeSql(right)

const foreignKeyActions: Readonly<Record<string, ForeignKeyAction>> = {
  cascade: "cascade",
  "no action": "no action",
  restrict: "restrict",
  "set default": "set default",
  "set null": "set null",
}

const foreignKeyAction = (action: string): ForeignKeyAction => {
  const normalized = action.toLowerCase()
  return Object.hasOwn(foreignKeyActions, normalized) ? foreignKeyActions[normalized]! : "no action"
}

const isDefinedStrings = (items: ReadonlyArray<string | undefined>): items is string[] => items.every(item => typeof item === "string")

const nonEmptyTuple = <T>(items: readonly T[]): [T, ...T[]] | undefined => items.length > 0 ? [items[0]!, ...items.slice(1)] : undefined

export function buildTables<TColumn, TTable, TExtra>(dialect: Dialect<TColumn, TTable, TExtra>, specs: Readonly<Record<string, AuthTableSpec>>, existing?: AuthExistingTables, schemaNames: readonly string[] = []): Record<string, TTable> {
  const tables: Record<string, TTable> = {}
  const tableColumns = (model: string): Record<string, TColumn> => {
    const entry = Object.hasOwn(tables, model) ? tables[model] : undefined
    // SAFETY: Drizzle tables expose their columns as properties named by the column keys.
    return entry as Record<string, TColumn>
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
    const hasUnique = (sqlColumns: readonly string[]) =>
      [...(current?.uniques ?? []), ...(current?.indexes ?? []).filter(entry => entry.unique && entry.where === undefined)].some(entry => sameColumnSet(entry.columns, sqlColumns))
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
        if (!current && !(field.index && dialect.rebuildsConstraints)) builder = builder.unique()
        else if (!hasUnique([name])) indexed.push({ name: indexName([key], true, `${model}_${key}_uidx`), unique: true, columns: [key] })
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
      if (field.index && !field.unique) indexed.push({ name: indexName([key], false, `${model}_${key}_idx`), unique: false, columns: [key] })
      columns[key] = builder
    }
    for (const fields of spec.unique ?? []) {
      if (!hasUnique(fields.map(authSqlName))) indexed.unshift({ name: indexName(fields, true, `${model}_${fields.join("_")}_uidx`), unique: true, columns: fields })
    }
    for (const extra of spec.indexes ?? []) indexed.push({ name: indexName(extra.columns, false, extra.name, extra.where), unique: false, columns: extra.columns, where: extra.where })
    const fieldOf = (column: string) => column === "id" ? "id" : Object.keys(spec.fields).find(key => authSqlName(key) === column)
    for (const index of current?.indexes ?? []) {
      const indexColumns = index.columns.map(column => typeof column === "string" ? fieldOf(column) : column)
      if (indexed.some(entry => entry.name === index.name) || !indexColumns.every(column => column !== undefined)) continue
      indexed.push({ name: index.name, unique: index.unique, columns: indexColumns, where: index.where })
    }
    const indexSqlColumns = (entry: { columns: readonly AuthTableIndexColumn[] }) => entry.columns.map(column => typeof column === "string" ? authSqlName(column) : column)
    const constraints = (current?.uniques ?? []).map(entry => entry.columns)
    const neededIndexes = indexed.filter((entry, position) => {
      if (entry.where !== undefined || entry.columns.some(column => typeof column !== "string")) return true
      const columns = indexSqlColumns(entry)
      const uniques = indexed.slice(0, entry.unique ? position : undefined).filter(other => other.unique && other.where === undefined).map(indexSqlColumns)
      return ![...constraints, ...uniques].some(unique => sameIndexColumns(entry.unique ? unique : unique.slice(0, columns.length), columns))
    })
    for (const foreignKey of current?.foreignKeys ?? []) {
      const fields = foreignKey.columns.map(fieldOf)
      const target = modelBySqlName.get(foreignKey.tableTo)
      const targetSpec = target && Object.hasOwn(specs, target) ? specs[target] : undefined
      const foreignFields = foreignKey.columnsTo.map(column => column === "id" ? "id" : Object.keys(targetSpec?.fields ?? {}).find(key => authSqlName(key) === column))
      if (!target || !isDefinedStrings(fields) || !isDefinedStrings(foreignFields)) continue
      if (fields.length === 1 && spec.fields[fields[0]!]?.references) continue
      foreignKeys.push({ name: foreignKey.name ?? `${authSqlName(model)}_${foreignKey.columns.join("_")}_${foreignKey.tableTo}_${foreignKey.columnsTo.join("_")}_fk`, fields, model: target, foreignFields, onDelete: foreignKeyAction(foreignKey.onDelete), onUpdate: foreignKeyAction(foreignKey.onUpdate) })
    }
    tables[model] = dialect.table(authSqlName(model), columns, table => [
      ...neededIndexes.flatMap((entry) => {
        const cols = nonEmptyTuple(entry.columns.map(column => typeof column === "string" ? table[column]! : sql.raw(column.expression)))
        return cols ? [dialect.index(entry.name, entry.unique, cols, entry.where)] : []
      }),
      ...(current?.uniques ?? []).flatMap((entry) => {
        const fields = entry.columns.map(fieldOf)
        if (!isDefinedStrings(fields)) return []
        const cols = nonEmptyTuple(fields.map(field => table[field]!))
        return cols ? [dialect.unique(entry.name, cols)] : []
      }),
      ...foreignKeys.flatMap((entry) => {
        const cols = nonEmptyTuple(entry.fields.map(field => table[field]!))
        const foreignCols = nonEmptyTuple(entry.foreignFields.map(field => tableColumns(entry.model)[field]!))
        return cols && foreignCols ? [dialect.foreignKey(entry.name, cols, foreignCols, entry)] : []
      }),
    ])
  }
  return tables
}

export type FieldData<F> = F extends { type: "boolean" } ? boolean
  : F extends { type: "date" } ? Date
    : F extends { type: "number" } ? number
      : F extends { type: "string" } ? string
        : F extends { type: "string[]" } ? string[]
          : F extends { type: "number[]" } ? number[]
            : unknown

type WithDefault<TBuilder, TDefault extends boolean> = TDefault extends true ? HasDefault<TBuilder> : TBuilder
export type WithColumnConstraints<TBuilder, TRequired extends boolean, TDefault extends boolean> = TRequired extends true
  ? NotNull<WithDefault<TBuilder, TDefault>>
  : WithDefault<TBuilder, TDefault>

type HasValue<TValue> = undefined extends TValue ? false : true
type FieldDefault<TField> = TField extends { defaultValue: infer TValue } ? HasValue<TValue> : false
export type HasFieldDefault<TField> = false extends FieldDefault<TField> ? false : true
export type InsertDefault<TField, TDefault extends boolean> = [TField] extends [{ onUpdate: true }] ? true : TDefault
export type FieldRequired<TField> = [TField] extends [{ required: true }] ? true : false

export type WithConstraints<TBuilder, TField> = WithColumnConstraints<TBuilder, FieldRequired<TField>, InsertDefault<TField, HasFieldDefault<TField>>>

type MergeFields<TUnion> = { [K in TUnion extends unknown ? keyof TUnion : never]: TUnion extends { readonly [P in K]: infer TField } ? TField : never }

type Prefer<TFirst, TSecond> = TFirst & Omit<TSecond, keyof TFirst>

type HasPlugin<TPlugins, TPlugin> = TPlugins extends readonly [infer TFirst, ...infer TRest]
  ? [TFirst] extends [TPlugin] ? true : HasPlugin<TRest, TPlugin>
  : TPlugins extends readonly [...infer TRest, infer TLast]
    ? [TLast] extends [TPlugin] ? true : HasPlugin<TRest, TPlugin>
    : false

export type SchemaPlugins<TOptions> = [TOptions] extends [{ plugins: infer TPlugins }]
  ? { [P in AuthSchemaPlugin]: false extends HasPlugin<TPlugins, P> ? never : P }[AuthSchemaPlugin]
  : never

type PluginFields<TPlugin extends AuthSchemaPlugin, TModel extends string> = TPlugin extends unknown
  ? AuthPluginSchemas[TPlugin] extends { fields: { readonly [K in TModel]: infer TFields } } ? TFields : never
  : never

export type PluginTables<TPlugin extends AuthSchemaPlugin> = MergeFields<TPlugin extends unknown
  ? AuthPluginSchemas[TPlugin] extends { tables: infer TTables } ? TTables : never
  : never>

type GuaranteedFieldKeys<TFields, TKey = keyof TFields> = TKey extends keyof TFields
  ? string extends TKey ? never : [TFields] extends [Record<TKey, AuthTableField>] ? TKey : never
  : never

type AdditionalFields<TOptions, TModel extends string> = [TOptions] extends [{ additionalFields: { readonly [K in TModel]: infer TFields } }]
  ? Pick<TFields, GuaranteedFieldKeys<TFields>>
  : {}

export type TableFields<TOptions, TModel extends AuthTableName> = Prefer<
  Prefer<AuthCoreTableSpecs[TModel]["fields"], MergeFields<PluginFields<SchemaPlugins<TOptions>, TModel>>>,
  AdditionalFields<TOptions, TModel>
>

export type PluginTableFields<TOptions, TTable extends keyof PluginTables<SchemaPlugins<TOptions>>> =
  PluginTables<SchemaPlugins<TOptions>>[TTable] extends { fields: infer TFields } ? Prefer<TFields, AdditionalFields<TOptions, TTable & string>> : never

export type UuidIds<TOptions> = [TOptions] extends [{ generateId: "uuid" }] ? true : false

type Lower = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m" | "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x" | "y" | "z"
type Upper = Uppercase<Lower>
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"

export type SqlName<TName extends string, TPrevious extends string = "", TResult extends string = ""> =
  TName extends `${infer TChar}${infer TRest}`
    ? SqlName<TRest, TChar, `${TResult}${TChar extends Upper
      ? TPrevious extends Lower | Digit ? "_" : TPrevious extends Upper ? TRest extends `${Lower}${string}` ? "_" : "" : ""
      : ""}${Lowercase<TChar>}`>
    : TResult

export type ExistingColumns<TExisting, TModel extends string> =
  [TExisting] extends [Record<SqlName<TModel>, { columns: infer TColumns }>] ? TColumns : never
