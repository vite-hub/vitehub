import { sql } from "drizzle-orm"

import { runBatchWithCommitHooks } from "./after-commit.ts"

import type { AnyRelations } from "drizzle-orm"
import type { BatchItem, BatchResponse } from "drizzle-orm/batch"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"

type SyncDatabase = SQLiteAsyncDatabase<"sync", unknown, AnyRelations>
type SqliteQueries = readonly BatchItem<"sqlite">[]
type SqliteBatchResult<T extends SqliteQueries> = number extends T["length"] ? unknown[] : BatchResponse<T>
type SyncQuery = { prepare(): { execute(): { sync(): unknown } } }

export function runSqliteBatch<T extends SqliteQueries>(db: SyncDatabase, queries: readonly [...T]): Promise<SqliteBatchResult<T>>
export async function runSqliteBatch(db: SyncDatabase, queries: SqliteQueries): Promise<unknown[]> {
  if (!queries.length) return []
  return runBatchWithCommitHooks(queries, () => {
    db.run(sql`begin`)
    try {
      const results = queries.map((query) => {
        const bound: SyncQuery = Object.create(query, { session: { value: db._.session } })
        return bound.prepare().execute().sync()
      })
      db.run(sql`commit`)
      return results
    }
    catch (error) {
      try {
        db.run(sql`rollback`)
      }
      catch {
        // SQLite can end the transaction itself on some errors. The statement error is the one to report.
      }
      throw error
    }
  })
}

export function withSqliteBatch<TDatabase extends SyncDatabase>(db: TDatabase) {
  return Object.assign(db, {
    batch: <T extends SqliteQueries>(queries: readonly [...T]) => runSqliteBatch(db, queries),
  })
}
