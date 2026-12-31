import { sql } from "drizzle-orm"

import { commentsErrorDiagnostics } from "./operations-core/errors.ts"
import { commentsTables } from "./tables.ts"

export interface CommentsMigrationOptions {
  /** `postgresql` for a Postgres Database. Default `sqlite`: SQLite, libSQL, and D1. */
  dialect?: "sqlite" | "postgresql"
  /** The SQL name of the threads table that tells if the tables exist. Default `vitehub_comment_threads`. */
  table?: string
}

interface MigrationDatabase {
  all?: (query: ReturnType<typeof sql.raw>) => unknown[] | PromiseLike<unknown[]>
  run?: (query: ReturnType<typeof sql.raw>) => unknown
  execute?: (query: ReturnType<typeof sql.raw>) => PromiseLike<unknown>
  batch?: (queries: unknown[]) => Promise<unknown>
  transaction?: (run: (target: MigrationDatabase) => void | Promise<void>) => unknown
}

function runSqliteStatements(db: MigrationDatabase, statements: readonly string[], start = 0): void | Promise<void> {
  for (let index = start; index < statements.length; index++) {
    const result = db.run!(sql.raw(statements[index]!))
    if (typeof result === "object" && result !== null && "then" in result && typeof result.then === "function") {
      return Promise.resolve(result).then(() => runSqliteStatements(db, statements, index + 1))
    }
  }
}

function names(rows: unknown): string[] {
  const list = Array.isArray(rows) ? rows : Array.isArray(Reflect.get(Object(rows), "rows")) ? Reflect.get(Object(rows), "rows") as unknown[] : []
  return list.map(row => String(Array.isArray(row) ? row[0] : Object.values(Object(row))[0]))
}

async function hasCommentTables(db: MigrationDatabase, postgres: boolean, table = "vitehub_comment_threads"): Promise<boolean> {
  const name = `'${table.replaceAll("'", "''")}'`
  if (postgres) return names(await db.execute!(sql.raw(`SELECT column_name FROM information_schema.columns WHERE table_name = ${name} AND table_schema = current_schema()`))).length > 0
  return names(await db.all!(sql.raw(`SELECT name FROM pragma_table_info(${name})`))).length > 0
}

/**
 * Creates the comment tables of a SQLite, libSQL, or D1 Drizzle database that miss them. All statements run in one
 * batch or transaction, so a failure changes nothing, and a second run does nothing.
 */
export async function migrateComments(db: object): Promise<void> {
  // SAFETY: Drizzle databases of every supported driver have these methods.
  const target = db as MigrationDatabase
  if (target.batch) await target.batch(commentsTables.map(statement => target.run!(sql.raw(statement))))
  else if (target.transaction) await target.transaction(tx => runSqliteStatements(tx, commentsTables))
  else throw commentsErrorDiagnostics.COMMENTS_MIGRATION_DATABASE_UNSUPPORTED()
}

/**
 * Who keeps the comment tables of a Database up to date.
 * - `comments`: Comments opened the Database itself, such as the SQLite file or D1 binding of `comments()`. Before the
 *   first query of each process it runs `migrateComments()` and creates the tables that are missing.
 * - `app`: the app's migrations do, as with a ViteHub Database. Before the first query of each process Comments reads
 *   the tables, and fails with `COMMENTS_R0019` until a migration creates them.
 */
export type CommentsSchemaOwner = "comments" | "app"

/**
 * A function that the store awaits before each query: it prepares or checks the tables until one call succeeds, then
 * does nothing. A failure is not kept, so the next query tries again, and a Database that a migration fixed works
 * without a restart. Calls do not share a pending promise: a Cloudflare Worker never settles the promise of a request
 * that ended, so each call that starts before the first success does its own work.
 */
export function commentsSchemaGate(db: object, owner: CommentsSchemaOwner, options: CommentsMigrationOptions = {}): () => Promise<void> {
  let ready = false
  async function prepare(): Promise<void> {
    if (owner === "comments") return migrateComments(db)
    // SAFETY: Drizzle databases of every supported driver have these methods; `postgres` picks the ones it calls.
    if (!await hasCommentTables(db as MigrationDatabase, options.dialect === "postgresql", options.table)) throw Object.assign(commentsErrorDiagnostics.COMMENTS_R0019(), { status: 503 })
  }
  return async () => {
    if (ready) return
    await prepare()
    ready = true
  }
}
