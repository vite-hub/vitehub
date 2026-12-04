import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2"
import { databases } from "@vite-hub/database/runtime/registry"
import { getAuthTables } from "better-auth/db"
import { getTableColumns, is, isTable } from "drizzle-orm"
import { PgAsyncDatabase } from "drizzle-orm/pg-core"

import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { assertAuthDatabaseIdStrategy, authDatabaseIdColumnError, authDatabaseSchemaError } from "./database-options.ts"
import { assertAuthDatabaseNames } from "./database-schema-options.ts"
import { authJoinRelations } from "./table-specs.ts"

import type { BetterAuthOptions } from "better-auth"
import type { AnyRelations } from "drizzle-orm"
import type { AuthAppDatabase } from "./types.ts"

export type { AuthAppDatabase } from "./types.ts"

function assertAuthDatabaseSchema(options: BetterAuthOptions, schema: Readonly<Record<string, unknown>>, database: string, postgres: boolean): void {
  const uuidIds = options.advanced?.database?.generateId === "uuid"
  const fix = "Import the plugin by name from its package, such as `import { admin } from \"better-auth/plugins\"`, and call it in `server/auth.ts` or in a file that it imports with a relative path. Auth does not read a default import of the plugin, or a namespace that a local file re-exports. Write `additionalFields` inline in `server/auth.ts`, so that the Auth Vite plugin adds the columns. Then run `vitehub database generate` and apply the migration"
  for (const [model, table] of Object.entries(getAuthTables(options))) {
    const drizzleTable = Object.hasOwn(schema, model) ? schema[model] : undefined
    if (!isTable(drizzleTable)) throw authDatabaseSchemaError(`the ${JSON.stringify(database)} Database has no \`${model}\` table. ${fix}`)
    const columns = getTableColumns(drizzleTable)
    const uuidColumn = columns.id?.getSQLType() === "uuid"
    if (postgres && uuidColumn !== uuidIds) throw authDatabaseIdColumnError(database, model, uuidColumn)
    for (const key of Object.keys(table.fields)) {
      if (!Object.hasOwn(columns, key)) throw authDatabaseSchemaError(`the \`${model}\` table of the ${JSON.stringify(database)} Database has no \`${key}\` column. ${fix}`)
    }
  }
}

function assertAuthDatabaseJoins(options: BetterAuthOptions, relations: AnyRelations, schema: Readonly<Record<string, unknown>>, database: string): void {
  if (!options.advanced?.database?.joins) return
  const additionalFields: Readonly<Record<string, object | undefined>> = { user: options.user?.additionalFields, session: options.session?.additionalFields, account: options.account?.additionalFields, verification: options.verification?.additionalFields }
  const tables = Object.fromEntries(Object.entries(getAuthTables(options)).map(([model, table]) => {
    const additional = additionalFields[model]
    return [model, { fields: Object.fromEntries(Object.entries(table.fields).filter(([key]) => !additional || !Object.hasOwn(additional, key))) }]
  }))
  for (const { model, key } of authJoinRelations(tables)) {
    if (relations[model]?.relations[key]) continue
    const drizzleTable = schema[model]
    const collides = isTable(drizzleTable) && Object.hasOwn(getTableColumns(drizzleTable), key)
    throw authDatabaseSchemaError(collides
      ? `the \`${model}\` table of the ${JSON.stringify(database)} Database has a column named \`${key}\`, so it cannot have the \`${key}\` relation that \`advanced.database.joins\` reads. Rename the column, or turn off \`advanced.database.joins\``
      : `the \`${model}\` table of the ${JSON.stringify(database)} Database has no \`${key}\` relation, which \`advanced.database.joins\` reads. Add it to the \`relations\` of the Database Definition, or turn off \`advanced.database.joins\``)
  }
}

/**
 * The Better Auth `database` adapter for the app Database `name` (default `"default"`). Pass it inline as the
 * `database` of `defineAuth()`. Auth then adds the Better Auth tables, the fields of `admin()` when the Definition calls it, the
 * Console MCP OAuth tables, the table of Better Auth's limiter, the `additionalFields` of the Definition, and the tables of
 * the plugins that it calls, such as `twoFactor()` and `apiKey()`, to that Database. The adapter uses the Database of each
 * request: SQLite, libSQL, Cloudflare D1, or Postgres.
 */
export function authDatabase(name: string = "default"): AuthAppDatabase {
  const adapter = (options: Parameters<AuthAppDatabase>[0]): ReturnType<AuthAppDatabase> => {
    assertAuthDatabaseIdStrategy(options.advanced?.database?.generateId)
    assertAuthDatabaseNames(options)
    const entry = Object.hasOwn(databases, name) ? databases[name] : undefined
    if (!entry || !Object.hasOwn(entry.schema, "user")) {
      throw authErrorDiagnostics.AUTH_R0019({ message: `[vitehub] \`authDatabase(${JSON.stringify(name)})\` found no Better Auth tables in the ${JSON.stringify(name)} Database. Pass \`authDatabase()\` inline as the \`database\` of \`defineAuth()\` so that Auth adds them, then run \`vitehub database generate\` and \`vitehub database migrate\`. \`vitehub inspect definitions --kind database\` lists the tables of each Database.` })
    }
    const postgres = is(entry.db, PgAsyncDatabase)
    assertAuthDatabaseSchema(options, entry.schema, name, postgres)
    assertAuthDatabaseJoins(options, entry.relations, entry.schema, name)
    return drizzleAdapter(entry.db, { provider: postgres ? "pg" : "sqlite", schema: entry.schema })(options)
  }
  return Object.assign(adapter, { vitehubDatabase: name })
}
