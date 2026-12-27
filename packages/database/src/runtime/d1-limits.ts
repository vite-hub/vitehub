import { isRuntimeArrayBuffer } from "@vite-hub/runtime/internal/runtime-type"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

const d1Limits = {
  boundParameters: 100,
  statementBytes: 100_000,
  valueBytes: 2_000_000,
} as const

const encoder = /*#__PURE__*/ new TextEncoder()

function assertD1Query(sql: string): void {
  if (sql.length * 3 <= d1Limits.statementBytes) return
  const bytes = encoder.encode(sql).byteLength
  if (bytes > d1Limits.statementBytes) throw databaseErrorDiagnostics.DATABASE_D1_STATEMENT_TOO_LONG({ bytes, limit: d1Limits.statementBytes })
}

function assertD1Value(value: unknown): void {
  if (typeof value === "string") {
    if (value.length * 3 <= d1Limits.valueBytes) return
    const bytes = encoder.encode(value).byteLength
    if (bytes > d1Limits.valueBytes) throw databaseErrorDiagnostics.DATABASE_D1_VALUE_TOO_LARGE({ bytes, limit: d1Limits.valueBytes })
    return
  }
  if (typeof value !== "object" || value === null) return
  if (ArrayBuffer.isView(value) || isRuntimeArrayBuffer(value)) {
    if (value.byteLength > d1Limits.valueBytes) throw databaseErrorDiagnostics.DATABASE_D1_VALUE_TOO_LARGE({ bytes: value.byteLength, limit: d1Limits.valueBytes })
  }
}

function assertD1Params(params: readonly unknown[]): void {
  if (params.length > d1Limits.boundParameters) throw databaseErrorDiagnostics.DATABASE_D1_TOO_MANY_PARAMETERS({ count: params.length, limit: d1Limits.boundParameters })
  for (let index = 0; index < params.length; index++) assertD1Value(params[index])
}

/** Throws the D1 error for a statement that Cloudflare D1 rejects. `params` are the bound values, by position or by name. */
export function assertD1Statement(sql: string, params: readonly unknown[] | Record<string, unknown> | undefined): void {
  assertD1Query(sql)
  if (params === undefined) return
  assertD1Params(Array.isArray(params) ? params : Object.values(params))
}

interface D1StatementLike {
  all?: () => unknown
  bind: (...params: unknown[]) => unknown
  first?: (...args: unknown[]) => unknown
  raw?: (...args: unknown[]) => unknown
  run?: () => unknown
}

class CheckedD1Statement {
  readonly inner: D1StatementLike

  constructor(inner: D1StatementLike) {
    this.inner = inner
  }

  bind(...params: unknown[]) {
    assertD1Params(params)
    return this.inner.bind(...params)
  }

  all() {
    return this.inner.all!()
  }

  first(...args: unknown[]) {
    return this.inner.first!(...args)
  }

  raw(...args: unknown[]) {
    return this.inner.raw!(...args)
  }

  run() {
    return this.inner.run!()
  }
}

function unwrapCheckedStatements(statements: readonly unknown[]): readonly unknown[] {
  for (let index = 0; index < statements.length; index++) {
    if (statements[index] instanceof CheckedD1Statement) {
      return statements.map(statement => statement instanceof CheckedD1Statement ? statement.inner : statement)
    }
  }
  return statements
}

/** A D1 binding that checks each statement before the binding runs it. An empty batch resolves `[]`, as on libSQL. */
export function checkD1Limits<TDatabase extends object>(database: TDatabase): TDatabase {
  const wrapper: object = Object.create(database)
  const rawPrepare: unknown = Reflect.get(database, "prepare", database)
  if (typeof rawPrepare === "function") {
    // SAFETY: `prepare` on a D1 binding accepts a SQL string and returns a D1 statement.
    const prepare = rawPrepare.bind(database) as (query: string) => D1StatementLike
    Reflect.set(wrapper, "prepare", (query: string) => {
      assertD1Query(query)
      const statement = prepare(query)
      return typeof statement.bind === "function" ? new CheckedD1Statement(statement) : statement
    })
  }
  const rawBatch: unknown = Reflect.get(database, "batch", database)
  if (typeof rawBatch === "function") {
    // SAFETY: `batch` on a D1 binding accepts a list of statements and returns a promise of results.
    const batch = rawBatch.bind(database) as (statements: readonly unknown[]) => Promise<unknown>
    Reflect.set(wrapper, "batch", async (statements: readonly unknown[]) =>
      statements.length ? await batch(unwrapCheckedStatements(statements)) : [])
  }
  for (const name of ["exec", "dump", "withSession", "getBookmark"]) {
    const value: unknown = Reflect.get(database, name, database)
    if (typeof value === "function") Reflect.set(wrapper, name, value.bind(database))
  }
  // SAFETY: `wrapper` inherits from `database` and overrides only `prepare` and `batch` with limit checks.
  return wrapper as TDatabase
}

type LibsqlStatement = string | { args?: readonly unknown[] | Record<string, unknown>, sql: string } | [string, (readonly unknown[] | Record<string, unknown>)?]

function assertLibsqlStatement(statement: LibsqlStatement, args?: readonly unknown[] | Record<string, unknown>): void {
  if (typeof statement === "string") return assertD1Statement(statement, args)
  if (Array.isArray(statement)) return assertD1Statement(statement[0], statement[1])
  assertD1Statement(statement.sql, statement.args)
}

function bindClientMembers<TClient extends object>(target: TClient, wrapper: Record<PropertyKey, unknown>): void {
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

/**
 * A libSQL client that rejects what Cloudflare D1 rejects. The dev server uses it when local SQLite stands in for a D1
 * binding, so a query that fails on D1 fails in development with the same code.
 */
export function checkLibsqlD1Limits<TClient extends object>(client: TClient): TClient {
  const wrapper: Record<PropertyKey, unknown> = Object.create(client)
  const rawExecute: unknown = Reflect.get(client, "execute", client)
  if (typeof rawExecute === "function") {
    Reflect.set(wrapper, "execute", async (statement: LibsqlStatement, args?: readonly unknown[] | Record<string, unknown>) => {
      assertLibsqlStatement(statement, args)
      return Reflect.apply(rawExecute, client, args === undefined ? [statement] : [statement, args])
    })
  }
  const rawBatch: unknown = Reflect.get(client, "batch", client)
  if (typeof rawBatch === "function") {
    Reflect.set(wrapper, "batch", async (statements: LibsqlStatement[], ...rest: unknown[]) => {
      for (let index = 0; index < statements.length; index++) assertLibsqlStatement(statements[index]!)
      return Reflect.apply(rawBatch, client, [statements, ...rest])
    })
  }
  const rawTransaction: unknown = Reflect.get(client, "transaction", client)
  if (typeof rawTransaction === "function") {
    Reflect.set(wrapper, "transaction", async (...args: unknown[]) => checkLibsqlD1Limits(Object(await Reflect.apply(rawTransaction, client, args))))
  }
  bindClientMembers(client, wrapper)
  // SAFETY: `wrapper` inherits from `client` and overrides only `execute`, `batch`, and `transaction` with limit checks.
  return wrapper as TClient
}
