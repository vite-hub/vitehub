import { is } from "drizzle-orm"
import { PgAsyncRaw } from "drizzle-orm/pg-core"

import type { AnyRelations } from "drizzle-orm"
import type { BatchItem } from "drizzle-orm/batch"
import type { PostgresDrizzle } from "./postgres-database.ts"

/**
 * Runs the queries of `db.batch()` in order in one transaction, as D1 and libSQL do. A query builder of `db` sends its
 * query on the session that built it, so each one runs on a copy that uses the session of the transaction.
 */
export async function runPostgresBatch<TRelations extends AnyRelations>(db: PostgresDrizzle<TRelations>, queries: readonly BatchItem<"pg">[]): Promise<unknown[]> {
  if (!queries.length) return []
  return await db.transaction(async (tx) => {
    const session: unknown = Reflect.get(tx, "session")
    const results: unknown[] = []
    for (const query of queries) {
      if (is(query, PgAsyncRaw)) {
        results.push(await tx.execute(query.getSQL()))
        continue
      }
      const copy: object = Object.create(Object.getPrototypeOf(query))
      results.push(await Object.assign(copy, query, { session }))
    }
    return results
  })
}
