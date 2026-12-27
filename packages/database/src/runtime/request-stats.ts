import { AsyncLocalStorage } from "node:async_hooks"
import { requestLog } from "@vite-hub/internal/runtime/request-log"

/** The database work of one request, as its wide event shows it under `database`. */
export interface DatabaseRequestStats {
  /** Calls to a database. A batch is one call. */
  calls: number
  /** Milliseconds with at least one call in flight: how long the request waited for its databases. */
  ms: number
  /** The most calls in flight at the same time. 1 means every call waited for the one before it. */
  maxConcurrent: number
}

interface RequestStatsState {
  stats: DatabaseRequestStats
  inFlight: number
  since: number
}

const storageKey = Symbol.for("vitehub.database.request-stats")
const activeKey = Symbol.for("vitehub.database.request-stats.active")
const runtimeGlobal = globalThis as typeof globalThis & Record<symbol, unknown>
const storage = (runtimeGlobal[storageKey] ||= new AsyncLocalStorage<RequestStatsState>()) as AsyncLocalStorage<RequestStatsState>
// SAFETY: Only this module reads and writes `activeKey` on `globalThis`, always as `{ count: number }`.
const activeCounter = (runtimeGlobal[activeKey] ||= { count: 0 }) as { count: number }

/**
 * Nitro middleware: runs the rest of the request with its own database stats, and sets them on the request's wide event
 * (`database`) once the handler settles. Without an evlog request logger, the request runs as it is.
 * Work that continues after the response, such as `waitUntil()`, is not counted.
 */
export function runWithDatabaseRequestStats(event: unknown, next: () => unknown): unknown {
  if (storage.getStore()) return next()
  const log = requestLog(event)
  if (!log) return next()
  const state: RequestStatsState = { stats: { calls: 0, ms: 0, maxConcurrent: 0 }, inFlight: 0, since: 0 }
  const report = () => {
    if (state.stats.calls) log.set({ database: { ...state.stats, ms: Math.round(state.stats.ms) } })
  }
  return storage.run(state, async () => {
    activeCounter.count++
    try {
      return await next()
    }
    finally {
      activeCounter.count--
      report()
    }
  })
}

/** Runs one call to a database and counts it for the active request. Outside a measured request, it only runs it. */
export function trackDatabaseCall<T>(call: () => PromiseLike<T>): Promise<T> {
  if (activeCounter.count === 0) return Promise.resolve(call())
  const state = storage.getStore()
  if (!state) return Promise.resolve(call())
  if (state.inFlight++ === 0) state.since = performance.now()
  state.stats.calls++
  state.stats.maxConcurrent = Math.max(state.stats.maxConcurrent, state.inFlight)
  const settle = () => {
    if (--state.inFlight === 0) state.stats.ms += performance.now() - state.since
  }
  let pending: PromiseLike<T>
  try {
    pending = call()
  }
  catch (error) {
    settle()
    return Promise.reject(error)
  }
  return Promise.resolve(pending).finally(settle)
}

/**
 * Drizzle's `$client` stays the client the app configured, so `db.$client` is still the binding or the driver's client.
 * Only Drizzle's own queries go through the counting client.
 */
export function keepOwnClient<TDatabase extends object>(db: TDatabase, client: unknown): TDatabase {
  Reflect.set(db, "$client", client)
  return db
}

interface D1StatementLike {
  bind: (...params: unknown[]) => D1StatementLike
  all: () => Promise<unknown>
  first: (...args: unknown[]) => Promise<unknown>
  raw: (...args: unknown[]) => Promise<unknown>
  run: () => Promise<unknown>
}

function trackedMethod<TTarget extends object>(target: TTarget, value: Function): (...args: unknown[]) => unknown {
  return (...args: unknown[]) => activeCounter.count === 0
    ? Reflect.apply(value, target, args)
    : trackDatabaseCall<unknown>(() => Reflect.apply(value, target, args))
}

function bindUnwrappedMembers<TClient extends object, TWrapper extends object>(target: TClient, wrapper: TWrapper): void {
  const seen = new Set<PropertyKey>(Reflect.ownKeys(wrapper))
  seen.add("constructor")
  for (let current: object | null = target; current && current !== Object.prototype && current !== Function.prototype; current = Object.getPrototypeOf(current)) {
    for (const key of Reflect.ownKeys(current)) {
      if (seen.has(key)) continue
      seen.add(key)
      const descriptor = Object.getOwnPropertyDescriptor(current, key)
      if (!descriptor) continue
      if (typeof descriptor.get === "function" || typeof descriptor.set === "function") {
        Object.defineProperty(wrapper, key, {
          configurable: true,
          enumerable: descriptor.enumerable,
          ...(descriptor.get ? { get: () => descriptor.get!.call(target) } : {}),
          ...(descriptor.set ? { set: value => descriptor.set!.call(target, value) } : {}),
        })
      }
      else if (typeof descriptor.value === "function") {
        Reflect.set(wrapper, key, descriptor.value.bind(target))
      }
    }
  }
}

function wrapTransactionCallback<TTarget extends object, TTransaction extends object>(
  target: TTarget,
  value: Function,
  wrap: (transaction: TTransaction) => TTransaction,
) {
  return (...args: unknown[]) => Reflect.apply(value, target, args.map(arg => typeof arg === "function"
    ? (transaction: TTransaction, ...rest: unknown[]) => Reflect.apply(arg, undefined, [wrap(transaction), ...rest])
    : arg))
}

class TrackedD1Statement {
  readonly inner: D1StatementLike

  constructor(inner: D1StatementLike) {
    this.inner = inner
  }

  bind(...params: unknown[]): TrackedD1Statement {
    return new TrackedD1Statement(this.inner.bind(...params))
  }

  all() {
    return activeCounter.count ? trackDatabaseCall(() => this.inner.all()) : this.inner.all()
  }

  first(...args: unknown[]) {
    return activeCounter.count ? trackDatabaseCall(() => this.inner.first(...args)) : this.inner.first(...args)
  }

  raw(...args: unknown[]) {
    return activeCounter.count ? trackDatabaseCall(() => this.inner.raw(...args)) : this.inner.raw(...args)
  }

  run() {
    return activeCounter.count ? trackDatabaseCall(() => this.inner.run()) : this.inner.run()
  }
}

/** A Cloudflare D1 binding that counts every statement run and every batch for the active request. */
export function trackD1Database<TDatabase extends object>(database: TDatabase): TDatabase {
  const wrapper: object = Object.create(database)
  const rawPrepare: unknown = Reflect.get(database, "prepare", database)
  if (typeof rawPrepare === "function") {
    // SAFETY: `prepare` on a D1 binding accepts a SQL string and returns a D1 statement.
    const prepare = rawPrepare.bind(database) as (query: string) => D1StatementLike
    Reflect.set(wrapper, "prepare", (query: string) => {
      const statement = prepare(query)
      return typeof statement.bind === "function" ? new TrackedD1Statement(statement) : statement
    })
  }
  const rawBatch: unknown = Reflect.get(database, "batch", database)
  if (typeof rawBatch === "function") {
    // SAFETY: `batch` on a D1 binding accepts a list of statements and returns a promise of results.
    const batch = rawBatch.bind(database) as (statements: readonly unknown[]) => Promise<unknown>
    Reflect.set(wrapper, "batch", (statements: readonly unknown[]) => {
      const native = statements.map(statement => statement instanceof TrackedD1Statement ? statement.inner : statement)
      return activeCounter.count ? trackDatabaseCall(() => batch(native)) : batch(native)
    })
  }
  const rawExec: unknown = Reflect.get(database, "exec", database)
  if (typeof rawExec === "function") {
    // SAFETY: `exec` on a D1 binding accepts a SQL string and returns a promise of the execution summary.
    const exec = rawExec.bind(database) as (query: string) => Promise<unknown>
    Reflect.set(wrapper, "exec", (query: string) =>
      activeCounter.count === 0
        ? exec(query)
        : trackDatabaseCall(() => exec(query)))
  }
  for (const name of ["dump", "withSession", "getBookmark"]) {
    const value: unknown = Reflect.get(database, name, database)
    if (typeof value === "function") Reflect.set(wrapper, name, value.bind(database))
  }
  // SAFETY: `wrapper` inherits from `database` and overrides only the tracked D1 methods with matching signatures.
  return wrapper as TDatabase
}

const LIBSQL_CALLS = ["execute", "batch", "migrate", "executeMultiple", "commit", "rollback"] as const

/** A libSQL client, or one of its transactions, that counts every call for the active request. */
export function trackLibsqlClient<TClient extends object>(client: TClient): TClient {
  const wrapper: Record<PropertyKey, unknown> = Object.create(client)
  for (const name of LIBSQL_CALLS) {
    const value: unknown = Reflect.get(client, name, client)
    if (typeof value === "function") Reflect.set(wrapper, name, trackedMethod(client, value))
  }
  const transaction: unknown = Reflect.get(client, "transaction", client)
  if (typeof transaction === "function") {
    const tracked = trackedMethod(client, transaction)
    Reflect.set(wrapper, "transaction", async (...args: unknown[]) => trackLibsqlClient(Object(await tracked(...args))))
  }
  bindUnwrappedMembers(client, wrapper)
  // SAFETY: `wrapper` inherits from `client` and overrides only the tracked libSQL methods with matching signatures.
  return wrapper as TClient
}

function trackPostgresQuery<TQuery extends object>(query: TQuery): TQuery {
  const then: unknown = Reflect.get(query, "then")
  if (typeof then !== "function") return query
  let counted: Promise<unknown> | undefined
  Reflect.set(query, "then", (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) => {
    counted ??= activeCounter.count === 0
      ? new Promise((resolve, reject) => Reflect.apply(then, query, [resolve, reject]))
      : trackDatabaseCall(() => new Promise((resolve, reject) => Reflect.apply(then, query, [resolve, reject])))
    return counted.then(onFulfilled, onRejected)
  })
  return query
}

/** A postgres.js client, or a transaction's client, that counts every query for the active request. */
export function trackPostgresClient<TClient extends object>(client: TClient): TClient {
  let wrapper: object
  if (typeof client === "function") {
    const callable = (...args: unknown[]) => {
      const result: unknown = Reflect.apply(client, undefined, args)
      if (activeCounter.count === 0) return result
      return (typeof result === "object" && result !== null) || typeof result === "function" ? trackPostgresQuery(result) : result
    }
    Object.setPrototypeOf(callable, client)
    wrapper = callable
  }
  else {
    wrapper = Object.create(client)
  }
  const unsafe: unknown = Reflect.get(client, "unsafe", client)
  if (typeof unsafe === "function") {
    Reflect.set(wrapper, "unsafe", (...args: unknown[]) => {
      const result: unknown = Reflect.apply(unsafe, client, args)
      if (activeCounter.count === 0) return result
      return (typeof result === "object" && result !== null) || typeof result === "function" ? trackPostgresQuery(result) : result
    })
  }
  for (const name of ["begin", "savepoint"]) {
    const value: unknown = Reflect.get(client, name, client)
    if (typeof value === "function") Reflect.set(wrapper, name, wrapTransactionCallback(client, value, trackPostgresClient))
  }
  bindUnwrappedMembers(client, wrapper)
  // SAFETY: `wrapper` inherits from `client` (and remains callable when `client` is a function) with matching signatures.
  return wrapper as TClient
}

const PGLITE_CALLS = ["exec", "query", "sql"] as const

/**
 * A PGlite client, or one of its transactions, that counts every query for the active request. PGlite has private
 * fields, so each method runs on the client itself.
 */
export function trackPgliteClient<TClient extends object>(client: TClient): TClient {
  const wrapper: Record<PropertyKey, unknown> = Object.create(client)
  for (const name of PGLITE_CALLS) {
    const value: unknown = Reflect.get(client, name, client)
    if (typeof value === "function") Reflect.set(wrapper, name, trackedMethod(client, value))
  }
  const transaction: unknown = Reflect.get(client, "transaction", client)
  if (typeof transaction === "function") {
    Reflect.set(wrapper, "transaction", wrapTransactionCallback(client, transaction, trackPgliteClient))
  }
  bindUnwrappedMembers(client, wrapper)
  // SAFETY: `wrapper` inherits from `client` and pre-binds all methods and accessors to `client`.
  return wrapper as TClient
}

/** A node-postgres pool, or a client of it, that counts each promise query for the active request. */
export function trackNodePostgresClient<TClient extends object>(client: TClient): TClient {
  const wrapper: Record<PropertyKey, unknown> = Object.create(client)
  const query: unknown = Reflect.get(client, "query", client)
  if (typeof query === "function") {
    const tracked = trackedMethod(client, query)
    Reflect.set(wrapper, "query", (...args: unknown[]) => typeof args.at(-1) === "function" ? Reflect.apply(query, client, args) : tracked(...args))
  }
  const connect: unknown = Reflect.get(client, "connect", client)
  if (typeof connect === "function") {
    Reflect.set(wrapper, "connect", (...args: unknown[]) => {
      const connected: unknown = Reflect.apply(connect, client, args)
      return connected instanceof Promise ? connected.then(poolClient => trackNodePostgresClient(Object(poolClient))) : connected
    })
  }
  bindUnwrappedMembers(client, wrapper)
  // SAFETY: `wrapper` inherits from `client` and overrides only `query` and `connect` with matching signatures.
  return wrapper as TClient
}
