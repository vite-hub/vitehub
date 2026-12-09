/** Adds dialect-aware raw queries and tracks each transaction's lifetime, savepoints, and commit hooks. */
import { isRecord, isRecordOrFunction } from "@vite-hub/internal/object"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { runTransactionWithCommitHooks, transactionDatabaseKey } from "./after-commit.ts"

import type { DatabaseDialect } from "../types.ts"
import type { TransactionOwner } from "./after-commit.ts"

export type TransactionQuery = (transaction: TransactionOwner, text: string, params: readonly unknown[]) => Promise<Record<string, unknown>[]>

const transactionDialect = Symbol.for("vitehub.database.transaction")

/**
 * Whether `value` is the `tx` of `db.transaction()` on a ViteHub Database, of `dialect` when it is set. The root `db` is
 * not a transaction. It stays `true` after the callback ends; `tx.$query()` then rejects with `DATABASE_TRANSACTION_ENDED`.
 */
export function isDatabaseTransaction(value: unknown, dialect?: DatabaseDialect): boolean {
  if (!isRecordOrFunction(value)) return false
  const brand: unknown = Reflect.get(value, transactionDialect)
  return dialect === undefined ? brand === "sqlite" || brand === "postgresql" : brand === dialect
}

const retryCodes = new Set(["40001", "40P01"])
const maxRetries = 3

function shouldRetry(error: unknown): boolean {
  for (let depth = 0; depth < 8 && isRecordOrFunction(error); depth++) {
    if (typeof error.code === "string" && retryCodes.has(error.code)) return true
    error = error.cause
  }
  return false
}

export function trackTransactionScopes(database: TransactionOwner, dialect: DatabaseDialect, query: TransactionQuery, checkForAbortedCommit = false, parentActive?: () => boolean): void {
  const transaction: unknown = Reflect.get(database, "transaction")
  if (typeof transaction !== "function") return
  if (!parentActive) Object.defineProperty(database, transactionDatabaseKey, { value: database })
  const run = function (this: TransactionOwner, callback: (tx: TransactionOwner) => unknown, options: unknown[]) {
    return runTransactionWithCommitHooks(this, mark => Reflect.apply(transaction, this, [async (tx: TransactionOwner) => {
      let open = true
      const active = () => open && (parentActive?.() ?? true)
      Object.defineProperty(tx, transactionDialect, { value: dialect })
      Object.defineProperty(tx, "$query", {
        async value(text: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
          if (!active()) throw databaseErrorDiagnostics.DATABASE_TRANSACTION_ENDED()
          return await query(tx, text, params)
        },
      })
      const hooks = mark(tx)
      trackTransactionScopes(tx, dialect, query, checkForAbortedCommit, active)
      try {
        const result = await callback(tx)
        if (!parentActive && checkForAbortedCommit && hooks.length > 0) {
          try {
            await query(tx, "SELECT 1", [])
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
    async value(this: TransactionOwner, callback: (tx: TransactionOwner) => unknown, ...options: unknown[]) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await run.call(this, callback, options)
        }
        catch (error) {
          if (dialect !== "postgresql" || parentActive || attempt >= maxRetries || !shouldRetry(error)) throw error
          await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt * (0.5 + Math.random())))
        }
      }
    },
  })
}
