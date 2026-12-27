import { createAuthPostgresSchema } from "./schema-postgres.ts"
import { createAuthSqliteSchema } from "./schema-sqlite.ts"

import type { AuthPostgresSchema } from "./schema-postgres.ts"
import type { AuthSqliteSchema } from "./schema-sqlite.ts"

export { authPluginSchemas, authTableSpecs, resolveAuthTableSpecs } from "./table-specs.ts"
export type { AuthCoreModel, AuthCoreTableSpecs, AuthPluginSchemas, AuthSchemaOptions, AuthSchemaPlugin, AuthTableField, AuthTableIndex, AuthTableIndexColumn, AuthTableName, AuthTableSpec } from "./table-specs.ts"
export { createAuthSqliteSchema } from "./schema-sqlite.ts"
export type { AuthSqliteCoreTable, AuthSqliteSchema, AuthSqliteSchemaFor, AuthSqliteTable, AuthSqliteTableOf } from "./schema-sqlite.ts"
export { createAuthPostgresSchema } from "./schema-postgres.ts"
export type { AuthPostgresCoreTable, AuthPostgresSchema, AuthPostgresSchemaFor, AuthPostgresTable, AuthPostgresTableOf } from "./schema-postgres.ts"

declare global {
  namespace ViteHub {
    interface AuthRegistry {}
  }
}

type RegisteredAuthSchema<TExport extends string, TCore> = ViteHub.AuthRegistry extends { schema: { readonly [K in TExport]: infer TSchema } } ? TSchema : TCore

// SAFETY: `createAuthSqliteSchema({})` builds each table of `authTableSpecs` with the columns that `AuthSqliteSchema` types.
export const authSqliteSchema: RegisteredAuthSchema<"authSqliteSchema", AuthSqliteSchema> = /* @__PURE__ */ createAuthSqliteSchema({}) as unknown as RegisteredAuthSchema<"authSqliteSchema", AuthSqliteSchema>

// SAFETY: `createAuthPostgresSchema({})` builds each table of `authTableSpecs` with the columns that `AuthPostgresSchema` types.
export const authPostgresSchema: RegisteredAuthSchema<"authPostgresSchema", AuthPostgresSchema> = /* @__PURE__ */ createAuthPostgresSchema({}) as unknown as RegisteredAuthSchema<"authPostgresSchema", AuthPostgresSchema>
