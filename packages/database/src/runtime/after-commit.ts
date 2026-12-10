/**
 * Commit hooks for ViteHub transactions and batches. Each `transaction()` of the Drizzle adapter marks its `tx` with a
 * state that holds the hooks. A nested transaction hands its hooks to its parent when it commits, and the outermost
 * one runs them after its commit, before `db.transaction()` resolves. A rollback drops them. A hook never changes the
 * result of the transaction. On D1, `db.batch()` runs the hooks of its statements after the batch commits.
 */
import { logFailure } from "@vite-hub/internal/runtime/request-log"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

type CommitHook = () => unknown

/** A Drizzle database or transaction. Its `transaction()` opens a transaction, or a savepoint in a transaction. */
export interface TransactionOwner {
  transaction?: unknown
}

interface TransactionState {
  readonly hooks: CommitHook[]
  open: boolean
  readonly root: object
}

const stateKey: unique symbol = Symbol.for("vitehub.database.after-commit")
export const transactionDatabaseKey: unique symbol = Symbol.for("vitehub.database.transaction-database")

export function transactionDatabase<Database extends object>(db: Database): object {
  const instance: unknown = Reflect.get(db, transactionDatabaseKey)
  return typeof instance === "object" && instance !== null ? instance : db
}

function readState(value: unknown): TransactionState | undefined {
  const state: unknown = value !== null && (typeof value === "object" || typeof value === "function") ? Reflect.get(value, stateKey) : undefined
  // SAFETY: only this module writes `stateKey`, and it writes a `TransactionState`.
  return state as TransactionState | undefined
}

/**
 * Runs `hook` after the outermost transaction of `tx` commits. When the transaction rolls back, `hook` does not run.
 * A hook in a nested `tx.transaction()` runs only when that nested transaction and every transaction around it commit.
 * `await db.transaction()` resolves after its hooks settle. A hook that throws does not change the result of the
 * transaction, because the data is already committed: ViteHub logs the error.
 *
 * Works on `db.transaction()` of every ViteHub Database that has interactive transactions: postgres.js, node-postgres,
 * PGlite, and libSQL. Cloudflare D1 has no interactive transaction, so `db.batch()` runs the hooks of its statements.
 *
 * @example
 * await db.transaction(async (tx) => {
 *   await tx.insert(orders).values(order)
 *   afterCommit(tx, () => console.log(`order ${order.id} saved`))
 * })
 */
export function afterCommit(tx: unknown, hook: CommitHook): void {
  openState(tx).hooks.push(hook)
}

function openState(tx: unknown): TransactionState {
  const state = readState(tx)
  if (!state) throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_NO_TRANSACTION()
  if (!state.open) throw databaseErrorDiagnostics.DATABASE_TRANSACTION_ENDED()
  return state
}

/**
 * The Drizzle database of the outermost transaction of `tx`. Throws `DATABASE_AFTER_COMMIT_NO_TRANSACTION` when `tx` is
 * not a ViteHub transaction, and `DATABASE_TRANSACTION_ENDED` when its callback has ended.
 */
export function openTransactionRoot(tx: unknown): object {
  return openState(tx).root
}

/**
 * Throws unless `tx` is the `tx` of an open `transaction()` callback on `db`, or of a transaction nested in it. A
 * primitive that writes in the transaction of the caller, such as Daemon state, calls it before it writes.
 */
export function joinTransaction<Database extends object>(db: Database, tx: unknown): void {
  if (openTransactionRoot(tx) !== transactionDatabase(db)) throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_WRONG_DATABASE()
}

async function runHooks(hooks: readonly CommitHook[]): Promise<void> {
  const results = await Promise.allSettled(hooks.map(async hook => await hook()))
  for (const result of results) {
    if (result.status === "fulfilled") continue
    const error: unknown = result.reason
    logFailure({ field: "database", fields: { op: "after-commit" }, message: "Database afterCommit() hook failed after the commit", error }, () => {
      console.error("[vitehub] An afterCommit() hook failed. The transaction is committed.", error)
    })
  }
}

/**
 * Runs one `transaction()` call of `owner`, a Drizzle database or transaction, with commit hooks. `run` gets `mark`,
 * which it calls with the `tx` of the callback before user code runs. A nested transaction hands its hooks to its
 * parent when it commits. The outermost one runs them after its commit.
 */
export async function runTransactionWithCommitHooks<T>(owner: TransactionOwner, run: (mark: (tx: TransactionOwner) => CommitHook[]) => Promise<T>): Promise<T> {
  const parent = readState(owner)
  const state: TransactionState = { hooks: [], open: true, root: parent?.root ?? transactionDatabase(owner) }
  let result: T
  try {
    result = await run((tx) => {
      Object.defineProperty(tx, stateKey, { configurable: true, value: state })
      return state.hooks
    })
  }
  finally {
    state.open = false
  }
  if (parent) parent.hooks.push(...state.hooks)
  else await runHooks(state.hooks)
  return result
}

/** Wraps a Drizzle `transaction` method so that each call tracks commit hooks, also in nested transactions. */
export function withCommitHooks(transaction: (...args: never[]) => unknown) {
  return function (this: TransactionOwner, callback: (tx: TransactionOwner) => unknown, ...options: unknown[]): Promise<unknown> {
    return runTransactionWithCommitHooks(this, mark => Promise.resolve(Reflect.apply(transaction, this, [async (tx: TransactionOwner) => {
      mark(tx)
      const nested: unknown = Reflect.get(tx, "transaction")
      // SAFETY: `nested` is the Drizzle `transaction` method of `tx`, which has the shape of the outer one.
      if (typeof nested === "function") Object.defineProperty(tx, "transaction", { configurable: true, writable: true, value: withCommitHooks(nested as (...args: never[]) => unknown) })
      return await callback(tx)
    }, ...options])))
  }
}

const batchHooksKey: unique symbol = Symbol.for("vitehub.database.batch-after-commit")

/** Makes `db.batch()` run `hook` after the batch that holds `statement` commits. */
export function afterBatchCommit<T extends object>(statement: T, hook: CommitHook): T {
  const hooks: unknown = Reflect.get(statement, batchHooksKey)
  if (Array.isArray(hooks)) hooks.push(hook)
  else Object.defineProperty(statement, batchHooksKey, { configurable: true, value: [hook] })
  return statement
}

/** Runs `batch(statements)`, then the hooks of its statements. */
export async function runBatchWithCommitHooks<T>(statements: readonly unknown[], batch: () => Promise<T>): Promise<T> {
  const result = await batch()
  const hooks: CommitHook[] = []
  for (const statement of statements) {
    const own: unknown = statement !== null && typeof statement === "object" ? Reflect.get(statement, batchHooksKey) : undefined
    // SAFETY: only `afterBatchCommit()` writes `batchHooksKey`, and it writes an array of hooks.
    if (Array.isArray(own)) hooks.push(...own as CommitHook[])
  }
  await runHooks(hooks)
  return result
}
