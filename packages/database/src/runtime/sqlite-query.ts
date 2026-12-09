/** Executes positional SQL on the active SQLite session without interpolating the caller's parameters. */
import { isRecord } from "@vite-hub/internal/object"
import { is } from "drizzle-orm"
import { SQLiteSession } from "drizzle-orm/sqlite-core"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { trackTransactionScopes } from "./transaction.ts"

import type { RuntimeDrizzleDatabase } from "../types.ts"

async function runSqliteQuery(database: object, text: string, params: readonly unknown[]): Promise<Record<string, unknown>[]> {
  const session: unknown = Reflect.get(database, "session")
  if (!is(session, SQLiteSession)) throw databaseErrorDiagnostics.DATABASE_TRANSACTION_QUERY_UNSUPPORTED()
  const rows: unknown = await session.prepareQuery({ params: [...params], sql: text }, "objects", false, "all").all()
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

export function withSqliteQuery<TDatabase extends { transaction?: unknown }>(database: TDatabase): TDatabase & Pick<RuntimeDrizzleDatabase<Record<string, unknown>>, "$query"> {
  trackTransactionScopes(database, "sqlite", runSqliteQuery)
  return addSqliteQuery(database, (text, params) => runSqliteQuery(database, text, params))
}

export function addSqliteQuery<TDatabase extends object>(database: TDatabase, query: (text: string, params: readonly unknown[]) => Promise<Record<string, unknown>[]>): TDatabase & Pick<RuntimeDrizzleDatabase<Record<string, unknown>>, "$query"> {
  Object.defineProperty(database, "$query", {
    configurable: true,
    async value(text: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
      return await query(text, params)
    },
  })
  // SAFETY: `$query` is defined above, and the caller's `Row` names the columns that its SQL selects.
  return database as TDatabase & Pick<RuntimeDrizzleDatabase<Record<string, unknown>>, "$query">
}
