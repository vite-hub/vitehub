import { AsyncLocalStorage } from "node:async_hooks"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { resolveLocalSqlitePath } from "./local-path.ts"

import type { Client, InArgs, InStatement, Transaction, TransactionMode } from "@libsql/client"

interface WriteQueue {
  readonly file: string
  tail: Promise<void>
}

interface Lease {
  readonly queue: WriteQueue
  active: boolean
  release: () => void
}

interface TransactionScope {
  readonly parent?: TransactionScope
  lease?: Lease
}

const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
const queues = (runtimeGlobal[Symbol.for("vitehub.database.sqlite-write-queues")] ||= new Map<string, WriteQueue>()) as Map<string, WriteQueue>
const scopes = (runtimeGlobal[Symbol.for("vitehub.database.sqlite-write-scopes")] ||= new AsyncLocalStorage<TransactionScope>()) as AsyncLocalStorage<TransactionScope>

async function acquire(queue: WriteQueue): Promise<Lease> {
  for (let scope = scopes.getStore(); scope; scope = scope.parent) {
    if (scope.lease?.active && scope.lease.queue === queue) throw databaseErrorDiagnostics.DATABASE_WRITE_INSIDE_TRANSACTION({ file: queue.file })
  }
  let release!: () => void
  const previous = queue.tail
  queue.tail = new Promise<void>(resolve => (release = resolve))
  await previous
  const lease: Lease = {
    queue,
    active: true,
    release() {
      if (!lease.active) return
      lease.active = false
      release()
    },
  }
  return lease
}

async function inQueue<T>(queue: WriteQueue, run: () => Promise<T>): Promise<T> {
  const lease = await acquire(queue)
  try {
    return await run()
  }
  finally {
    lease.release()
  }
}

function statementSql(statement: InStatement | string): string {
  return typeof statement === "string" ? statement : statement.sql
}

/**
 * Whether a statement only reads. A read does not need the write lock, so it skips the queue and also works on `db`
 * inside a transaction. A statement that this does not know counts as a write.
 */
export function isSqliteRead(sql: string): boolean {
  const text = sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, "")
  const keyword = /^[a-z]+/i.exec(text)?.[0]?.toLowerCase()
  if (keyword === "select" || keyword === "explain" || keyword === "values") return true
  if (keyword === "with") return !/\b(?:insert|update|delete|replace)\b/i.test(text)
  if (keyword === "pragma") return !text.includes("=")
  return false
}

function leasedTransaction(transaction: Transaction, lease: Lease): Transaction {
  return {
    batch: statements => transaction.batch(statements),
    close() {
      try {
        transaction.close()
      }
      finally {
        lease.release()
      }
    },
    get closed() {
      return transaction.closed
    },
    async commit() {
      await transaction.commit()
      lease.release()
    },
    execute: statement => transaction.execute(statement),
    executeMultiple: sql => transaction.executeMultiple(sql),
    async rollback() {
      try {
        await transaction.rollback()
      }
      finally {
        lease.release()
      }
    },
  }
}

function fileQueueKey(url: string): string | undefined {
  const path = resolveLocalSqlitePath(url)
  return path === ":memory:" || path === "" || /(?:^|[?&])mode=memory\b/.test(url) ? undefined : path
}

/**
 * A local SQLite client whose writes to its file run one at a time in this process. A transaction keeps its turn
 * until it commits or rolls back. The native client waits for the SQLite lock synchronously, so without the queue a
 * write that meets the lock of an open transaction blocks the thread that the transaction needs to finish, for the
 * whole busy timeout, and then fails with `SQLITE_BUSY`. Statements on a transaction skip the queue. A write on the
 * client inside a `db.transaction()` callback on the same file rejects with `DATABASE_WRITE_INSIDE_TRANSACTION`,
 * because it would wait forever. Reads skip the queue. Every transaction takes a turn, also a read transaction, because
 * its read lock stops a write on the client from committing. A failed commit keeps the turn until the transaction
 * rolls back or closes, because the transaction still holds the SQLite lock.
 */
export function withSqliteWriteQueue(client: Client, url: string): Client {
  const key = fileQueueKey(url)
  let queue: WriteQueue
  if (key === undefined) queue = { file: url, tail: Promise.resolve() }
  else {
    queue = queues.get(key) ?? { file: key, tail: Promise.resolve() }
    queues.set(key, queue)
  }

  return {
    batch: (statements: Array<InStatement | [string, InArgs?]>, mode?: TransactionMode) => {
      const reads = mode === "read" || statements.every(statement => isSqliteRead(Array.isArray(statement) ? statement[0] : statementSql(statement)))
      return reads ? client.batch(statements, mode) : inQueue(queue, () => client.batch(statements, mode))
    },
    close: () => client.close(),
    get closed() {
      return client.closed
    },
    execute: (statement: InStatement | string, args?: InArgs) => {
      const run = () => typeof statement === "string" ? client.execute(statement, args) : client.execute(statement)
      return isSqliteRead(statementSql(statement)) ? run() : inQueue(queue, run)
    },
    executeMultiple: (sql: string) => inQueue(queue, () => client.executeMultiple(sql)),
    migrate: (statements: InStatement[]) => inQueue(queue, () => client.migrate(statements)),
    get protocol() {
      return client.protocol
    },
    reconnect: () => client.reconnect(),
    sync: () => client.sync(),
    async transaction(mode?: TransactionMode) {
      const lease = await acquire(queue)
      let transaction: Transaction
      try {
        transaction = await client.transaction(mode)
      }
      catch (error) {
        lease.release()
        throw error
      }
      const scope = scopes.getStore()
      if (scope && !scope.lease) scope.lease = lease
      return leasedTransaction(transaction, lease)
    },
  }
}

/**
 * Runs each `db.transaction()` callback in its own scope, so that a write on `db` inside it can fail with
 * `DATABASE_WRITE_INSIDE_TRANSACTION` instead of waiting for the transaction that waits for it.
 */
export function withTransactionScopes<TDatabase extends { transaction: (...args: never[]) => unknown }>(db: TDatabase): TDatabase {
  const transaction = db.transaction
  return Object.assign(db, {
    transaction: (...args: Parameters<TDatabase["transaction"]>) => scopes.run({ parent: scopes.getStore() }, () => Reflect.apply(transaction, db, args)),
  })
}
