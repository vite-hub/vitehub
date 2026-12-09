import { invariant } from "@vite-hub/internal/invariant"
import { isRecord } from "@vite-hub/internal/object"
import { SQLiteSession } from "drizzle-orm/sqlite-core"

import { trackTransactionScopes } from "./transaction.ts"

import type { RuntimeDrizzleDatabase } from "../types.ts"

async function runSqliteQuery(database: object, text: string, params: readonly unknown[]): Promise<Record<string, unknown>[]> {
  const session: unknown = Reflect.get(database, "session")
  invariant(session instanceof SQLiteSession, "a Drizzle SQLite database or transaction has a session")
  const rows: unknown = await session.prepareQuery({ params: [...params], sql: text }, "objects", false, "all").all()
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

export function withSqliteQuery<TDatabase extends object>(database: TDatabase): TDatabase & Pick<RuntimeDrizzleDatabase<Record<string, unknown>>, "$query"> {
  trackTransactionScopes(database, "sqlite", runSqliteQuery)
  Object.defineProperty(database, "$query", {
    configurable: true,
    async value(text: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
      return await runSqliteQuery(database, text, params)
    },
  })
  // SAFETY: `$query` is defined above, and the caller's `Row` names the columns that its SQL selects.
  return database as TDatabase & Pick<RuntimeDrizzleDatabase<Record<string, unknown>>, "$query">
}
