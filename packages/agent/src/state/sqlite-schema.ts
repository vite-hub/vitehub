/**
 * SQLite and shared SQL schema, types, and migration dialect for Agent State.
 * Owns table naming, result row coercion, and idempotent SQLite schema migration
 * (batched into one write round trip when the driver supports `batch`).
 * Does not manage connections, locking, or runtime state operations.
 */

import type { WebhookQueueDelivery } from "@vite-hub/channels/server/internal"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { STATE_DATABASE_NOW as DB_NOW } from "../internal/state-database-clock.ts"
import { unsettledWebhookIndex } from "../internal/state-webhook-queue.ts"

export type MaybePromise<T> = T | Promise<T>

/** The tables of one Agent State store. */
export interface AgentStateTables {
  cache: string
  lists: string
  locks: string
  queue: string
  schemaVersion: string
  subscriptions: string
  webhookQueue: string
}

export interface SqliteAgentStateBatchStatement {
  args?: unknown[]
  sql: string
}

export type SqliteAgentStateRow = Record<string, unknown>

export interface SqliteAgentStateResult {
  rows?: SqliteAgentStateRow[]
}

export interface SqliteAgentStateExecutor {
  execute: (statement: string, args?: unknown[]) => MaybePromise<SqliteAgentStateResult | SqliteAgentStateRow[] | void>
}

export interface SqliteAgentStateDriver extends SqliteAgentStateExecutor {
  batch?: (statements: readonly SqliteAgentStateBatchStatement[], mode?: "read" | "write") => MaybePromise<Array<SqliteAgentStateResult | SqliteAgentStateRow[] | void>>
  connect?: () => MaybePromise<void>
  disconnect?: () => MaybePromise<void>
  transaction?: <T>(run: (executor: SqliteAgentStateExecutor) => MaybePromise<T>, scope?: string) => MaybePromise<T>
}

export interface SqliteAgentStateOptions {
  /** Custom drivers or clients must declare whether their storage survives a restart. */
  durable?: boolean
  driver: SqliteAgentStateDriver
  tablePrefix?: string
  /** Preserve Chat user transcripts, including existing rows, before expiry cleanup. */
  transcripts?: { retention: "forever" }
}

/** SQL access for a package that owns tables next to Agent State. */
export interface SqliteAgentStateExtensionExecutor {
  execute: (statement: string, args?: unknown[]) => Promise<SqliteAgentStateRow[]>
}

/**
 * Tables owned by one extension, such as a process host inbox, in the Agent State database.
 * Writes share the adapter's in-process serialization. On SQLite, transactions are `BEGIN IMMEDIATE`. On Postgres,
 * statements take `$1` parameters, and each transaction holds the advisory lock of the store.
 */
export interface SqliteAgentStateExtension extends SqliteAgentStateExtensionExecutor {
  /** The SQL dialect of the database. The extension writes its statements for it. */
  readonly dialect: "sqlite" | "postgresql"
  /** Prefix for the extension's own tables. It extends the Agent State table prefix. */
  readonly tablePrefix: string
  transaction: <T>(run: (executor: SqliteAgentStateExtensionExecutor) => Promise<T>) => Promise<T>
}

/**
 * The SQL that differs between the SQLite and Postgres stores. Statements use `?` parameters, and `placeholders`
 * turns them into the parameters of the database.
 */
export interface AgentStateSqlDialect {
  readonly name: "sqlite" | "postgresql"
  /** The database clock in epoch milliseconds. */
  readonly now: string
  /** The database clock plus the milliseconds of one `?` parameter, capped at `Number.MAX_SAFE_INTEGER`. */
  readonly time: string
  /** Reads the string `field` of the JSON text in `column`. */
  json(column: string, field: string): string
  serializeWebhook(delivery: WebhookQueueDelivery): string
  webhookPayload(value: string): string
  encodeWebhookKey(value: string): string
  decodeWebhookKey(value: string): string
  /** Keeps only the journal identity of a completed webhook delivery. */
  readonly supersededValue: string
  /** Matches the keys of Chat user transcript lists. */
  readonly transcriptKeys: string
  placeholders(statement: string): string
  /** Creates the tables of the current schema version in a new store. */
  migrate(store: {
    batch?: (statements: readonly SqliteAgentStateBatchStatement[], mode?: "read" | "write") => Promise<SqliteAgentStateRow[][]>
    execute: SqliteAgentStateExecutor
    tables: AgentStateTables
    transaction: <T>(run: (executor: SqliteAgentStateExecutor) => MaybePromise<T>) => Promise<T>
  }): Promise<void>
}

export interface LibsqlAgentStateClient {
  batch?: (statements: Array<string | { args?: unknown[]; sql: string }>, mode?: "deferred" | "read" | "write") => MaybePromise<SqliteAgentStateResult[]>
  close?: () => MaybePromise<void>
  execute: (statement: string | { args?: unknown[]; sql: string }) => MaybePromise<SqliteAgentStateResult>
  transaction: (mode?: "deferred" | "read" | "write") => MaybePromise<{
    close?: () => MaybePromise<void>
    commit: () => MaybePromise<void>
    execute: (statement: string | { args?: unknown[]; sql: string }) => MaybePromise<SqliteAgentStateResult>
    rollback: () => MaybePromise<void>
  }>
}

export interface LibsqlAgentStateOptions extends Omit<SqliteAgentStateOptions, "driver"> {
  authToken?: string
  client?: LibsqlAgentStateClient
  /** Owned file databases default to WAL. Use delete on volumes without shared-memory support. */
  journalMode?: "wal" | "delete"
  url?: string
}

export function tableName(prefix: string, name: string): string {
  const candidate = `${prefix}${name}`
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(candidate)) {
    throw agentDiagnostics.AGENT_R0849({ message: `[vitehub] Invalid SQLite Agent State table name "${candidate}". Use an alphanumeric tablePrefix.` })
  }
  return candidate
}

export function createTables(prefix = "vitehub_agent_state_"): AgentStateTables {
  return {
    cache: tableName(prefix, "cache"),
    lists: tableName(prefix, "lists"),
    locks: tableName(prefix, "locks"),
    queue: tableName(prefix, "queue"),
    schemaVersion: tableName(prefix, "schema_version"),
    subscriptions: tableName(prefix, "subscriptions"),
    webhookQueue: tableName(prefix, "webhook_queue"),
  }
}

export function rows(result: SqliteAgentStateResult | SqliteAgentStateRow[] | void): SqliteAgentStateRow[] {
  if (Array.isArray(result)) return result
  if (Array.isArray(result?.rows)) return result.rows
  return []
}

export function numberValue(value: unknown): number {
  return typeof value === "bigint" ? Number(value) : Number(value || 0)
}

export async function execute(executor: SqliteAgentStateExecutor, statement: string, args: unknown[] = []): Promise<SqliteAgentStateRow[]> {
  return rows(await executor.execute(statement, args))
}

function needsMigration(version: number): boolean {
  return version < 8
}

function sqliteMigrationStatements(tables: AgentStateTables, options: { backfillDebounceKey?: boolean } = {}): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS ${tables.subscriptions} (thread_id TEXT PRIMARY KEY)`,
    `CREATE TABLE IF NOT EXISTS ${tables.locks} (thread_id TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${tables.cache} (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.locks}_expires ON ${tables.locks}(expires_at)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.cache}_expires ON ${tables.cache}(expires_at) WHERE expires_at IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS ${tables.queue} (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, value TEXT NOT NULL, enqueued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.queue}_thread ON ${tables.queue}(thread_id, id)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.queue}_expires ON ${tables.queue}(expires_at)`,
    `CREATE TABLE IF NOT EXISTS ${tables.lists} (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, value TEXT NOT NULL, expires_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.lists}_key ON ${tables.lists}(key, id)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.lists}_expires ON ${tables.lists}(expires_at) WHERE expires_at IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS ${tables.webhookQueue} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        delivery_id TEXT NOT NULL,
        value TEXT NOT NULL,
        concurrency_group TEXT NOT NULL,
        concurrency_key TEXT,
        concurrency_limit INTEGER NOT NULL,
        lease_ttl_ms INTEGER NOT NULL,
        status TEXT NOT NULL,
        enqueued_at INTEGER NOT NULL,
        available_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        lease_token TEXT,
        lease_expires_at INTEGER,
        debounce_key TEXT,
        UNIQUE (scope, delivery_id)
      )`,
    ...(options.backfillDebounceKey
      ? [`UPDATE ${tables.webhookQueue} SET debounce_key = json_extract(value, '$.debounceKey') WHERE status != 'completed' AND debounce_key IS NULL AND json_extract(value, '$.debounceKey') IS NOT NULL`]
      : []),
    `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_claim ON ${tables.webhookQueue}(scope, status, available_at, id)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_group ON ${tables.webhookQueue}(concurrency_group, status, lease_expires_at)`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_key ON ${tables.webhookQueue}(concurrency_key, status, lease_expires_at) WHERE concurrency_key IS NOT NULL`,
    `DROP INDEX IF EXISTS idx_${tables.webhookQueue}_active_scope`,
    unsettledWebhookIndex(tables.webhookQueue),
    `DROP INDEX IF EXISTS idx_${tables.webhookQueue}_debounce`,
    `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_debounce ON ${tables.webhookQueue}(scope, debounce_key, id) WHERE status != 'completed' AND debounce_key IS NOT NULL`,
    `INSERT OR IGNORE INTO ${tables.schemaVersion} (version) VALUES (8)`,
  ]
}

async function migrateSqliteTables({ batch, execute: driver, tables, transaction }: Parameters<AgentStateSqlDialect["migrate"]>[0]): Promise<void> {
  let currentVersion = 0
  let hasSchemaVersionTable = true
  try {
    const versionRows = await execute(driver, `SELECT COALESCE(MAX(version), 0) as version FROM ${tables.schemaVersion}`)
    currentVersion = numberValue(versionRows[0]?.version)
    if (!needsMigration(currentVersion)) return
  } catch (error) {
    if (!(error instanceof Error) || !/no such table/i.test(error.message)) throw error
    hasSchemaVersionTable = false
  }
  if (!hasSchemaVersionTable && batch) {
    await batch(
      [
        `CREATE TABLE IF NOT EXISTS ${tables.schemaVersion} (version INTEGER PRIMARY KEY)`,
        ...sqliteMigrationStatements(tables),
      ].map(sql => ({ sql })),
      "write",
    )
    return
  }
  await transaction(async (tx) => {
    await execute(tx, `CREATE TABLE IF NOT EXISTS ${tables.schemaVersion} (version INTEGER PRIMARY KEY)`)
    const versionRows = await execute(tx, `SELECT COALESCE(MAX(version), 0) as version FROM ${tables.schemaVersion}`)
    if (!needsMigration(numberValue(versionRows[0]?.version))) return
    const columns = await execute(tx, `PRAGMA table_info(${tables.webhookQueue})`)
    if (columns.length > 0 && !columns.some(column => column.name === "debounce_key")) {
      await execute(tx, `ALTER TABLE ${tables.webhookQueue} ADD COLUMN debounce_key TEXT`)
    }
    for (const statement of sqliteMigrationStatements(tables, { backfillDebounceKey: columns.length > 0 })) await execute(tx, statement)
  })
}

/** SQLite and libSQL. The clock is `julianday('now')`. */
export const sqliteAgentStateDialect: AgentStateSqlDialect = {
  name: "sqlite",
  now: DB_NOW,
  time: `MIN(${DB_NOW} + ?, ${Number.MAX_SAFE_INTEGER})`,
  json: (column, field) => `json_extract(${column}, '$.${field}')`,
  serializeWebhook: delivery => JSON.stringify(delivery),
  webhookPayload: value => value,
  encodeWebhookKey: value => value,
  decodeWebhookKey: value => value,
  supersededValue: `CASE WHEN json_extract(value, '$.channelDeliveryId') IS NULL THEN '{}'
  ELSE json_object('channelDeliveryId', json_extract(value, '$.channelDeliveryId')) END`,
  transcriptKeys: "key GLOB 'chat:*:transcripts:user:*' OR key GLOB 'transcripts:user:*'",
  placeholders: statement => statement,
  migrate: migrateSqliteTables,
}

export function debounceMatch(dialect: AgentStateSqlDialect, column = "debounce_key", otherColumn?: string): string {
  const other = otherColumn ?? "?"
  const match = `${column} = ${other}`
  return dialect.name === "postgresql" ? `md5(${column}) = md5(${other}) AND ${match}` : match
}

export function debounceArgs(dialect: AgentStateSqlDialect, value: string): string[] {
  const key = dialect.encodeWebhookKey(value)
  return dialect.name === "postgresql" ? [key, key] : [key]
}
