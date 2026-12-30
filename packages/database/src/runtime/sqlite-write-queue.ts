import { AsyncLocalStorage } from "node:async_hooks"
import { realpathSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { resolveLocalSqlitePath } from "./local-path.ts"

import type { Client, InArgs, InStatement, Transaction, TransactionMode } from "@libsql/client"

interface WriteQueue {
  readonly file: string
  readonly waiters: Set<() => void>
  locked: boolean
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

const queueTimeoutMs = 5_000

async function acquire(queue: WriteQueue): Promise<Lease> {
  for (let scope = scopes.getStore(); scope; scope = scope.parent) {
    if (scope.lease?.active && scope.lease.queue === queue) throw databaseErrorDiagnostics.DATABASE_WRITE_INSIDE_TRANSACTION({ file: queue.file })
  }
  if (queue.locked) {
    await new Promise<void>((ready, reject) => {
      const admit = () => {
        clearTimeout(timer)
        queue.waiters.delete(admit)
        ready()
      }
      const timer = setTimeout(() => {
        queue.waiters.delete(admit)
        reject(Object.assign(new Error("SQLITE_BUSY: Timed out waiting for the local SQLite write queue"), { code: "SQLITE_BUSY" }))
      }, queueTimeoutMs)
      queue.waiters.add(admit)
    })
  }
  else queue.locked = true
  const lease: Lease = {
    queue,
    active: true,
    release() {
      if (!lease.active) return
      lease.active = false
      const next = queue.waiters.values().next().value
      if (next) next()
      else queue.locked = false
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

const readPragmas = new Set([
  "collation_list", "compile_options", "database_list", "foreign_key_check", "foreign_key_list", "function_list",
  "index_info", "index_list", "index_xinfo", "integrity_check", "module_list", "pragma_list", "quick_check",
  "table_info", "table_list", "table_xinfo",
])
const readPragmaGetters = new Set([
  "application_id", "busy_timeout", "cache_size", "foreign_keys", "freelist_count", "journal_mode", "locking_mode",
  "page_count", "page_size", "query_only", "schema_version", "synchronous", "user_version",
])

function isSqlWordCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code >= 128
}

function matchesLeadingKeyword(sql: string, start: number, lowerKeyword: string): boolean {
  const end = start + lowerKeyword.length
  if (end > sql.length) return false
  if (end < sql.length && isSqlWordCode(sql.charCodeAt(end))) return false
  for (let offset = 0; offset < lowerKeyword.length; offset++) {
    if ((sql.charCodeAt(start + offset) | 32) !== lowerKeyword.charCodeAt(offset)) return false
  }
  return true
}

function isSqliteRead(sql: string): boolean {
  let index = 0
  while (index < sql.length && sql.charCodeAt(index) <= 32) index++
  if (index >= sql.length) return false
  const first = sql.charCodeAt(index) | 32
  if (first === 115 && matchesLeadingKeyword(sql, index, "select")) return true
  if (
    (first === 105 && matchesLeadingKeyword(sql, index, "insert"))
    || (first === 117 && matchesLeadingKeyword(sql, index, "update"))
    || (first === 100 && matchesLeadingKeyword(sql, index, "delete"))
    || (first === 99 && (matchesLeadingKeyword(sql, index, "create") || matchesLeadingKeyword(sql, index, "commit")))
    || (first === 114 && (matchesLeadingKeyword(sql, index, "replace") || matchesLeadingKeyword(sql, index, "rollback")))
    || (first === 98 && matchesLeadingKeyword(sql, index, "begin"))
    || (first === 97 && matchesLeadingKeyword(sql, index, "alter"))
  ) return false
  const tokens = sql.matchAll(/\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[\w\u0080-\uFFFF$]+|./g)
  function next(): string | undefined {
    for (const [token] of tokens) {
      if (token.trim() && !token.startsWith("--") && !token.startsWith("/*")) return token.toLowerCase()
    }
  }
  let keyword = next()
  if (keyword === "explain") {
    keyword = next()
    if (keyword === "query" && next() === "plan") keyword = next()
  }
  if (keyword === "pragma") {
    let name = next()
    let suffix = next()
    if (suffix === ".") {
      name = next()
      suffix = next()
    }
    name = name?.replace(/^["'`[]|["'`\]]$/g, "")
    return name !== undefined && (readPragmas.has(name) || (readPragmaGetters.has(name) && (suffix === undefined || suffix === ";")))
  }
  if (keyword === "with") {
    function skipParentheses() {
      let depth = 1
      while (depth) {
        const token = next()
        if (token === undefined) return false
        if (token === "(") depth++
        if (token === ")") depth--
      }
      return true
    }
    let name = next()
    if (name === "recursive") name = next()
    while (name !== undefined) {
      let token = next()
      if (token === "(") {
        if (!skipParentheses()) return false
        token = next()
      }
      if (token !== "as") return false
      token = next()
      if (token === "not") token = next()
      if (token === "materialized") token = next()
      if (token !== "(" || !skipParentheses()) return false
      keyword = next()
      if (keyword !== ",") break
      name = next()
    }
  }
  return keyword === "select" || keyword === "values"
}

function leasedTransaction(transaction: Transaction, release: () => void): Transaction {
  function releaseIfClosed() {
    if (transaction.closed) release()
  }
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    }
    finally {
      releaseIfClosed()
    }
  }
  return {
    batch: statements => run(() => transaction.batch(statements)),
    close() {
      try {
        transaction.close()
      }
      finally {
        releaseIfClosed()
      }
    },
    get closed() {
      return transaction.closed
    },
    commit: () => run(() => transaction.commit()),
    execute: statement => run(() => transaction.execute(statement)),
    executeMultiple: sql => run(() => transaction.executeMultiple(sql)),
    rollback: () => run(() => transaction.rollback()),
  }
}

function fileQueueKey(url: string): string | undefined {
  const path = resolveLocalSqlitePath(url)
  if (path === ":memory:" || path === "" || /[?&]mode=memory(?:[&#]|$)/.test(url)) return
  try {
    return realpathSync(path)
  }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
    return resolve(realpathSync(dirname(path)), basename(path))
  }
}

/** Queues local SQLite writes and transactions by file. An open transaction keeps its turn until the driver ends it. */
export function withSqliteWriteQueue(client: Client, url: string): Client {
  const key = fileQueueKey(url)
  const queue = (key === undefined ? undefined : queues.get(key)) ?? { file: key ?? url, locked: false, waiters: new Set<() => void>() }
  if (key !== undefined) queues.set(key, queue)
  const transactions = new Set<Transaction>()
  let generation = 0

  function closeTransactions() {
    generation++
    for (const transaction of transactions) transaction.close()
  }

  return {
    batch: (statements: Array<InStatement | [string, InArgs?]>, mode?: TransactionMode) => {
      const reads = mode !== "write" && statements.every(statement => isSqliteRead(Array.isArray(statement) ? statement[0] : statementSql(statement)))
      return reads ? client.batch(statements, mode) : inQueue(queue, () => client.batch(statements, mode))
    },
    close() {
      try {
        closeTransactions()
      }
      finally {
        client.close()
      }
    },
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
    reconnect() {
      closeTransactions()
      return client.reconnect()
    },
    sync: () => client.sync(),
    async transaction(mode?: TransactionMode) {
      const lease = await acquire(queue)
      const started = generation
      let transaction: Transaction
      try {
        transaction = await client.transaction(mode)
      }
      catch (error) {
        lease.release()
        throw error
      }
      const scope = scopes.getStore()
      if (scope && !scope.lease?.active) scope.lease = lease
      const wrapped = leasedTransaction(transaction, () => {
        transactions.delete(wrapped)
        lease.release()
      })
      transactions.add(wrapped)
      if (generation !== started) wrapped.close()
      return wrapped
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
