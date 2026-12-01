import { isRecord } from "@vite-hub/internal/object"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"

import type { QueueTransaction } from "../types.ts"

const transactionActive = Symbol.for("vitehub.database.postgres.transaction-active")
type PostgresTransactionQuery = (text: string, params: readonly unknown[]) => Promise<Record<string, unknown>[]>

function readRows(value: unknown): Record<string, unknown>[] {
  const rows: unknown = Array.isArray(value) ? value : isRecord(value) ? value.rows : undefined
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

export function postgresTransactionQuery(transaction: QueueTransaction): PostgresTransactionQuery {
  const session: unknown = isRecord(transaction) && typeof transaction.rollback === "function" && isRecord(transaction._) ? transaction._.session : undefined
  const client: unknown = isRecord(session) ? session.client : undefined
  const query: unknown = typeof client === "function" ? Reflect.get(client, "unsafe") : isRecord(client) ? client.query : undefined
  if (typeof query !== "function") throw queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "driver" })
  const active: unknown = Reflect.get(transaction, transactionActive)
  if (typeof active !== "function") throw queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "driver" })
  const assertActive = () => {
    if (!active()) throw queueErrorDiagnostics.QUEUE_TRANSACTION_DATABASE_MISMATCH({ reason: "scope" })
  }
  assertActive()
  return (text, params) => {
    assertActive()
    const pending: PromiseLike<unknown> = Reflect.apply(query, client, [text, params])
    return new Promise<unknown>((resolve, reject) => pending.then(resolve, reject)).then(readRows)
  }
}
