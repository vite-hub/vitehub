import { isRecord, isRecordOrFunction } from "@vite-hub/internal/object"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { runTransactionWithCommitHooks, transactionDatabaseKey } from "./after-commit.ts"

import type { TransactionOwner } from "./after-commit.ts"

function readRows(value: unknown): Record<string, unknown>[] {
  const rows: unknown = Array.isArray(value) ? value : isRecord(value) ? value.rows : undefined
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

export type PostgresTransactionQueryOptions = { mode: "object" } | { checkForAbortedCommit: true }

function createTransactionQuery(transaction: object, active: () => boolean, queryOptions?: PostgresTransactionQueryOptions) {
  return async (text: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> => {
    if (!active()) throw databaseErrorDiagnostics.DATABASE_TRANSACTION_ENDED()
    const internals: unknown = Reflect.get(transaction, "_")
    const session: unknown = isRecord(internals) ? internals.session : undefined
    const client: unknown = isRecord(session) ? session.client : undefined
    const query = isRecord(client) ? client.query : isRecordOrFunction(client) ? client.unsafe : undefined
    if (typeof query !== "function") throw databaseErrorDiagnostics.DATABASE_TRANSACTION_QUERY_UNSUPPORTED()
    return readRows(await query.apply(client, queryOptions && "mode" in queryOptions ? [text, params, queryOptions] : [text, params]))
  }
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
        if (!parentActive && queryOptions && "checkForAbortedCommit" in queryOptions && hooks.length > 0) {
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
