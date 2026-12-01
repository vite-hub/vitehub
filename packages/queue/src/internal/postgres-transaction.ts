import { isRecord } from "@vite-hub/internal/object"

import type { QueueTransaction } from "../types.ts"

/** Runs one SQL statement with `$1` parameters on the connection of a transaction, and returns its rows. */
export type PostgresTransactionQuery = (text: string, params: readonly unknown[]) => Promise<Record<string, unknown>[]>

function readRows(value: unknown): Record<string, unknown>[] {
  const rows: unknown = Array.isArray(value) ? value : isRecord(value) ? value.rows : undefined
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

/**
 * Returns a query function on the connection of a Drizzle Postgres transaction: the postgres.js transaction client
 * (`unsafe()`) or the node-postgres client (`query()`) that Drizzle holds in `tx._.session.client`. Returns `undefined`
 * for any other value, such as a Drizzle Database, which is not a transaction.
 */
export function postgresTransactionQuery(transaction: QueueTransaction): PostgresTransactionQuery | undefined {
  if (typeof Reflect.get(transaction, "rollback") !== "function") return undefined
  const session: unknown = isRecord(transaction._) ? transaction._.session : undefined
  const client: unknown = isRecord(session) ? session.client : undefined
  if (typeof client !== "function" && !isRecord(client)) return undefined
  const unsafe: unknown = Reflect.get(client, "unsafe")
  if (typeof unsafe === "function") return async (text, params) => readRows(await Reflect.apply(unsafe, client, [text, params]))
  const query: unknown = Reflect.get(client, "query")
  if (typeof query === "function") return async (text, params) => readRows(await Reflect.apply(query, client, [text, params]))
  return undefined
}
