import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { readSchemaIdentity, stampSchemaIdentity } from "../internal/schema-identity.ts"
import { invariantError } from "@vite-hub/internal/invariant"
import { entityKindsOf, sql, type SQL } from "drizzle-orm"
import type { SQLiteAsyncRaw } from "drizzle-orm/sqlite-core"
import { useDatabase } from "@vite-hub/database"
import { trackD1Database } from "@vite-hub/database/runtime/request-stats"
import { d1AgentInvocationRetention } from "./d1-retention.ts"
import { lazyAgentInvocationStore } from "./lazy-store.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { cachedChatStreamSql, postgresChatStreamSql } from "../internal/chat-stream-sql.ts"
import { agentInvocationPostgresClient } from "./postgres-clients.ts"

import type { AgentInvocationD1Database, AgentInvocationD1Statement, D1AgentInvocationStoreOptions } from "./d1.ts"
import { markInstanceLocalAgentInvocationStore } from "../invocations.ts"
import type { AgentInvocationStore } from "../invocations.ts"
import type { ChatStreamSql } from "../internal/chat-stream-sql.ts"

/** `migrate` applies only to SQLite, libSQL, and D1. A Postgres Database gets its tables from its migrations. */
export interface DatabaseAgentInvocationStoreOptions extends Omit<D1AgentInvocationStoreOptions, "database"> {
  /** ViteHub database name. Defaults to "default". */
  database?: string
}

interface RuntimeConnection {
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- SQLiteAsyncRaw supplies the typed projection to this driver boundary.
  all<T extends Record<string, unknown> = Record<string, unknown>>(query: SQL): SQLiteAsyncRaw<T[]>
}

type RuntimeDatabase = RuntimeConnection & {
  batch(queries: readonly [SQLiteAsyncRaw<Record<string, unknown>[]>, ...Array<SQLiteAsyncRaw<Record<string, unknown>[]>>]): Promise<unknown[]>
  $client?: unknown
}

interface RuntimeD1Client {
  prepare(query: string): RuntimeD1Statement
  batch(statements: RuntimeD1BoundStatement[]): Promise<unknown[]>
}

interface RuntimeD1Statement {
  bind(...values: unknown[]): RuntimeD1BoundStatement
}

interface RuntimeD1BoundStatement {}

interface InvocationResult<T = Record<string, unknown>> {
  meta: { changes: number }
  results: T[]
}

interface InvocationStatement extends AgentInvocationD1Statement {
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The caller chooses the named row projection returned by its SQL statement.
  all<T = Record<string, unknown>>(): Promise<InvocationResult<T>>
  bind(...values: unknown[]): InvocationStatement
  querySql: SQL
}

interface InvocationDatabase extends AgentInvocationD1Database {
  prepare(query: string): InvocationStatement
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The D1 contract selects the row projection for each SQL batch.
  batch<T = Record<string, unknown>>(statements: InvocationStatement[]): Promise<InvocationResult<T>[]>
}

const writeStatement = /^\s*(?:INSERT|UPDATE|DELETE)\b/i
const returningClause = /\bRETURNING\b/i
let sqliteDialect: import("drizzle-orm/sqlite-core").SQLiteDialect | undefined

function statementSql(query: string, values: readonly unknown[]): SQL {
  const parts = query.split("?")
  if (parts.length - 1 !== values.length) {
    throw invariantError("ViteHub writes each Database Agent Invocation statement with one value for each placeholder")
  }
  return sql.join(parts.map((part, index) => index === 0 ? sql.raw(part) : sql`${values[index - 1]}${sql.raw(part)}`))
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The caller supplies the row projection after the runtime named-column check.
function statementResult<T = Record<string, unknown>>(rows: unknown[]): InvocationResult<T> {
  if (rows.some(row => typeof row !== "object" || row === null || Array.isArray(row))) {
    throw agentDiagnostics.AGENT_INVOCATIONS_DATABASE_DRIVER_UNSUPPORTED({ need: "a driver that returns named columns. The Cloudflare D1 HTTP driver is not supported" })
  }
  return {
    meta: { changes: rows.length },
    // SAFETY: The runtime check above verifies every result is a named row object.
    results: rows as T[],
  }
}

async function runBatch(database: RuntimeDatabase, queries: readonly SQL[]): Promise<unknown[][]> {
  const [first, ...rest] = queries
  if (!first) return []
  const raw = d1Client(database.$client)
  const client = raw && trackD1Database(raw)
  if (client) {
    const dialect = sqliteDialect ??= new (await import("drizzle-orm/sqlite-core")).SQLiteDialect()
    const statements = queries.map(query => dialect.sqlToQuery(query))
    const results = await client.batch(statements.map(statement => client.prepare(statement.sql).bind(...statement.params)))
    return results.map(result => {
      if (!isRuntimeRecord(result)) throw agentDiagnostics.AGENT_INVOCATIONS_DATABASE_DRIVER_UNSUPPORTED({ need: "a D1 batch driver that returns results" })
      const rows = Reflect.get(result, "results")
      if (!Array.isArray(rows)) throw agentDiagnostics.AGENT_INVOCATIONS_DATABASE_DRIVER_UNSUPPORTED({ need: "a D1 batch driver that returns rows" })
      return rows
    })
  }
  const results = await database.batch([database.all(first), ...rest.map(query => database.all(query))])
  return results.map(result => {
    if (!Array.isArray(result)) throw agentDiagnostics.AGENT_INVOCATIONS_DATABASE_DRIVER_UNSUPPORTED({ need: "a SQLite batch driver that returns rows" })
    return result
  })
}

function d1Client(value: unknown): RuntimeD1Client | undefined {
  if (!isRuntimeRecord(value) || typeof Reflect.get(value, "prepare") !== "function" || typeof Reflect.get(value, "batch") !== "function") return
  // SAFETY: The runtime shape check verifies the D1 prepare and batch methods used by this adapter.
  return value as unknown as RuntimeD1Client
}

function invocationDatabase(database: RuntimeDatabase): InvocationDatabase {
  const prepare = (query: string): InvocationStatement => {
    const text = writeStatement.test(query) && !returningClause.test(query) ? `${query} RETURNING 1 AS vitehub_changed` : query
    const create = (values: readonly unknown[]): InvocationStatement => {
      const query = (): SQL => statementSql(text, values)
      return {
        all: async <T = Record<string, unknown>>() => statementResult<T>(await database.all<T & Record<string, unknown>>(query())),
        bind: (...next: unknown[]) => create(next),
        get querySql() {
          return query()
        },
      }
    }
    return create([])
  }

  return {
    async batch<T = Record<string, unknown>>(statements: InvocationStatement[]) {
      const results = await runBatch(database, statements.map(statement => statement.querySql))
      return results.map(result => statementResult<T>(result))
    },
    prepare,
  }
}

function isPgAsyncDatabase(database: unknown): boolean {
  return entityKindsOf(database)?.has("PgAsyncDatabase") ?? false
}

function postgresClient(database: RuntimeDatabase, name: string) {
  if (!isPgAsyncDatabase(database)) return undefined
  return stampSchemaIdentity(agentInvocationPostgresClient(database.$client, name), readSchemaIdentity(database))
}

function runtimeDatabase(name: string): RuntimeDatabase {
  // SAFETY: Generated registry types restrict database names; the runtime lookup accepts any name and throws `DATABASE_NOT_FOUND` when it is absent.
  return (useDatabase as (database: string) => { db: RuntimeDatabase })(name).db
}

/**
 * The SQL connection that shared resumable chat streams use in a ViteHub Database. Postgres uses the journal client.
 * SQLite, libSQL, and D1 run the statements through the Database driver.
 */
export function databaseChatStreamSql(name = "default"): ChatStreamSql {
  const database = runtimeDatabase(name)
  const postgres = postgresClient(database, name)
  if (postgres) return stampSchemaIdentity(postgresChatStreamSql(postgres), readSchemaIdentity(database))
  const client = database.$client
  const identity = isRuntimeRecord(client) ? client : database
  const schemaId = readSchemaIdentity(database) ?? identity
  const all = database.all.bind(database)
  return cachedChatStreamSql(identity, () => stampSchemaIdentity({
    dialect: "sqlite",
    query: async (text, params = []) => statementResult(await all(statementSql(text, params))).results,
  }, schemaId))
}

/**
 * Agent Invocation store backed by a ViteHub Database. On SQLite, libSQL, and D1 it creates its table on first use.
 * On Postgres it uses the tables of `postgresAgentInvocationTables()`, which the Database migrations create.
 */
export function createDatabaseAgentInvocationStore(options: DatabaseAgentInvocationStoreOptions = {}): Required<AgentInvocationStore> {
  const { database: name = "default", ...storeOptions } = options
  d1AgentInvocationRetention(storeOptions)
  const adapters = new WeakMap<object, InvocationDatabase>()
  const probed = new WeakSet<object>()
  const runtime = (): RuntimeDatabase => runtimeDatabase(name)
  let sqlite: Required<Omit<AgentInvocationStore, "open">> | undefined
  let postgres: Required<Omit<AgentInvocationStore, "open">> | undefined
  const store = lazyAgentInvocationStore(async () => {
    if (postgresClient(runtime(), name)) {
      if (postgres) return postgres
      const { createPostgresAgentInvocationStore } = await import("./postgres-store.ts")
      const { migrate: _migrate, ...postgresOptions } = storeOptions
      return postgres ??= createPostgresAgentInvocationStore({
        ...postgresOptions,
        database: name,
        client() {
          const client = postgresClient(runtime(), name)
          if (!client) throw invariantError(`Database "${name}" changed from Postgres to another driver.`)
          return client
        },
      })
    }
    if (sqlite) return sqlite
    const { createD1AgentInvocationStore } = await import("./d1.ts")
    return sqlite ??= createD1AgentInvocationStore({
      ...storeOptions,
      async database() {
        const runtimeDatabase = runtime()
        const client = runtimeDatabase.$client
        const identity = isRuntimeRecord(client) ? client : runtimeDatabase
        const existing = adapters.get(identity)
        if (existing) return existing
        const schemaId = readSchemaIdentity(runtimeDatabase) ?? identity
        if (!d1Client(client) && !probed.has(schemaId)) {
          for (const rows of await runBatch(runtimeDatabase, [sql`SELECT 1 AS vitehub_probe`])) statementResult(rows)
          probed.add(schemaId)
        }
        const adapter = adapters.get(identity) ?? stampSchemaIdentity(invocationDatabase(runtimeDatabase), schemaId)
        adapters.set(identity, adapter)
        return adapter
      },
    })
  })
  return markInstanceLocalAgentInvocationStore(store, () => {
    const client = runtime().$client
    return isRuntimeRecord(client) && client.protocol === "file"
  })
}
