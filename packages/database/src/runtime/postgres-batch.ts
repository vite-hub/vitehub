import { is } from "drizzle-orm"
import { PgAsyncRaw } from "drizzle-orm/pg-core"

import { runBatchWithCommitHooks } from "./after-commit.ts"

import type { AnyRelations } from "drizzle-orm"
import type { BatchItem } from "drizzle-orm/batch"
import type { PostgresDrizzle } from "./postgres-database.ts"

/**
 * Runs the queries of `db.batch()` in order in one transaction, as D1 and libSQL do. A query builder of `db` sends its
 * query on the session that built it, so each one runs on a copy that uses the session of the transaction.
 */
export async function runPostgresBatch<TRelations extends AnyRelations>(db: PostgresDrizzle<TRelations>, queries: readonly BatchItem<"pg">[]): Promise<unknown[]> {
  if (!queries.length) return []
  return await runBatchWithCommitHooks(queries, () => db.transaction(async (tx) => {
    const session: object = Reflect.get(tx, "session")
    const results: unknown[] = []
    for (const query of queries) {
      if (is(query, PgAsyncRaw)) {
        const prepared: { query: unknown, mode: unknown, mapper: unknown } = Reflect.get(query, "prepared")
        const rebound: { execute: () => Promise<unknown> } = Reflect.apply(Reflect.get(session, "prepareQuery"), session, [prepared.query, prepared.mode, false, prepared.mapper])
        results.push(await rebound.execute())
        continue
      }
      const copy: object = Object.create(Object.getPrototypeOf(query))
      results.push(await Object.assign(copy, query, { session }))
    }
    return results
  }))
}

/** Adds `batch()` to a plain Drizzle Postgres database, so it matches the runtime database that `useDatabase()` returns. */
export function withPostgresBatch<TRelations extends AnyRelations, TDatabase extends PostgresDrizzle<TRelations>>(db: TDatabase): TDatabase & { batch: (queries: readonly BatchItem<"pg">[]) => Promise<unknown[]> } {
  return Object.assign(db, { batch: async (queries: readonly BatchItem<"pg">[]) => await runPostgresBatch(db, queries) })
}
