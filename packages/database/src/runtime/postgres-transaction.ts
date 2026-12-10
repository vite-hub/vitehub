import { isRecord, isRecordOrFunction } from "@vite-hub/internal/object"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { trackDatabaseCall } from "./request-stats.ts"
import { trackTransactionScopes } from "./transaction.ts"

import type { TransactionQuery } from "./transaction.ts"

import type { TransactionOwner } from "./after-commit.ts"

function readRows(value: unknown): Record<string, unknown>[] {
  const rows: unknown = Array.isArray(value) ? value : isRecord(value) ? value.rows : undefined
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

export type PostgresTransactionQueryOptions = { mode: "object" } | { queryMode?: "extended", checkForAbortedCommit?: true }

async function runClientQuery(client: unknown, text: string, params: readonly unknown[], queryOptions?: PostgresTransactionQueryOptions): Promise<Record<string, unknown>[]> {
  if (isRecord(client) && typeof client.query === "function") {
    const query = client.query
    if (queryOptions && "mode" in queryOptions) {
      return readRows(await trackDatabaseCall(() => query.call(client, text, params, queryOptions)))
    }
    if (queryOptions?.queryMode) return readRows(await query.call(client, { text, values: params, queryMode: queryOptions.queryMode }))
    return readRows(await query.call(client, text, params))
  }
  if (typeof client === "function" && isRecordOrFunction(client) && typeof client.unsafe === "function") {
    return readRows(await client.unsafe(text, params, { simple: false }))
  }
  throw databaseErrorDiagnostics.DATABASE_TRANSACTION_QUERY_UNSUPPORTED()
}

function postgresTransactionQuery(queryOptions?: PostgresTransactionQueryOptions): TransactionQuery {
  return async (transaction, text, params) => {
    const internals: unknown = Reflect.get(transaction, "_")
    const session: unknown = isRecord(internals) ? internals.session : undefined
    return await runClientQuery(isRecord(session) ? session.client : undefined, text, params, queryOptions)
  }
}

/** Adds `db.$query()` to `database`. It runs one statement outside a transaction, on the session client of `primary`. */
export function addPostgresQuery(database: object, primary: object, queryOptions?: PostgresTransactionQueryOptions): void {
  Object.defineProperty(database, "$query", {
    configurable: true,
    async value(text: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
      const session: unknown = Reflect.get(primary, "session")
      return await runClientQuery(isRecord(session) && "client" in session ? session.client : Reflect.get(primary, "$client"), text, params, queryOptions)
    },
  })
}

export function trackPostgresTransactionScopes(database: TransactionOwner, queryOptions?: PostgresTransactionQueryOptions): void {
  const checkForAbortedCommit = queryOptions && "checkForAbortedCommit" in queryOptions && queryOptions.checkForAbortedCommit
  trackTransactionScopes(database, "postgresql", postgresTransactionQuery(queryOptions), checkForAbortedCommit)
}
