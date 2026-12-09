import { isRecord, isRecordOrFunction } from "@vite-hub/internal/object"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { runTransactionWithCommitHooks, transactionDatabaseKey } from "./after-commit.ts"
import { trackDatabaseCall } from "./request-stats.ts"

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

function createTransactionQuery(transaction: object, active: () => boolean, queryOptions?: PostgresTransactionQueryOptions) {
  return async (text: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> => {
    if (!active()) throw databaseErrorDiagnostics.DATABASE_TRANSACTION_ENDED()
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

type TransactionHandle = Record<string, unknown>

const retryCodes = new Set(["40001", "40P01"])
const maxRetries = 3

function shouldRetry(error: unknown): boolean {
  for (let depth = 0; depth < 8 && isRecordOrFunction(error); depth++) {
    if (typeof error.code === "string" && retryCodes.has(error.code)) return true
    error = error.cause
  }
  return false
}

export function trackPostgresTransactionScopes(database: TransactionOwner, queryOptions?: PostgresTransactionQueryOptions, parentActive?: () => boolean): void {
  const transaction: unknown = Reflect.get(database, "transaction")
  if (typeof transaction !== "function") return
  if (!parentActive) Object.defineProperty(database, transactionDatabaseKey, { value: database })
  const run = function (this: TransactionHandle, callback: (tx: TransactionHandle) => unknown, options: unknown[]) {
    return runTransactionWithCommitHooks(this, mark => Reflect.apply(transaction, this, [async (tx: TransactionHandle) => {
      let open = true
      const active = () => open && (parentActive?.() ?? true)
      const query = createTransactionQuery(tx, active, queryOptions)
      Object.defineProperty(tx, "$query", { value: query })
      const hooks = mark(tx)
      trackPostgresTransactionScopes(tx, queryOptions, active)
      try {
        const result = await callback(tx)
        if (!parentActive && queryOptions && "checkForAbortedCommit" in queryOptions && queryOptions.checkForAbortedCommit && hooks.length > 0) {
          try {
            await query("SELECT 1")
          }
          catch (error) {
            if (!isRecord(error) || error.code !== "25P02") throw error
            hooks.length = 0
          }
        }
        return result
      }
      finally {
        open = false
      }
    }, ...options]))
  }

  Object.defineProperty(database, "transaction", {
    configurable: true,
    writable: true,
    async value(this: TransactionHandle, callback: (tx: TransactionHandle) => unknown, ...options: unknown[]) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await run.call(this, callback, options)
        }
        catch (error) {
          if (parentActive || attempt >= maxRetries || !shouldRetry(error)) throw error
          await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt * (0.5 + Math.random())))
        }
      }
    },
  })
}
