import { isRecord, isRecordOrFunction } from "@vite-hub/internal/object"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

function readRows(value: unknown): Record<string, unknown>[] {
  const rows: unknown = Array.isArray(value) ? value : isRecord(value) ? value.rows : undefined
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

export type PostgresTransactionQueryOptions = { mode: "object" }

function createTransactionQuery(transaction: object, active: () => boolean, queryOptions?: PostgresTransactionQueryOptions) {
  return async (text: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> => {
    if (!active()) throw databaseErrorDiagnostics.DATABASE_TRANSACTION_ENDED()
    const internals: unknown = Reflect.get(transaction, "_")
    const session: unknown = isRecord(internals) ? internals.session : undefined
    const client: unknown = isRecord(session) ? session.client : undefined
    const query = isRecord(client) ? client.query : isRecordOrFunction(client) ? client.unsafe : undefined
    if (typeof query !== "function") throw databaseErrorDiagnostics.DATABASE_TRANSACTION_QUERY_UNSUPPORTED()
    return readRows(await query.apply(client, queryOptions ? [text, params, queryOptions] : [text, params]))
  }
}

export function trackPostgresTransactionScopes(database: object, queryOptions?: PostgresTransactionQueryOptions, parentActive: () => boolean = () => true): void {
  const transaction: unknown = Reflect.get(database, "transaction")
  if (typeof transaction !== "function") return
  Object.defineProperty(database, "transaction", {
    configurable: true,
    writable: true,
    value(this: object, callback: (tx: object) => unknown, ...options: unknown[]) {
      return Reflect.apply(transaction, this, [async (tx: object) => {
        let open = true
        const active = () => open && parentActive()
        Object.defineProperty(tx, "$query", { value: createTransactionQuery(tx, active, queryOptions) })
        trackPostgresTransactionScopes(tx, queryOptions, active)
        try {
          return await callback(tx)
        }
        finally {
          open = false
        }
      }, ...options])
    },
  })
}
