import type { AgentChannelStateWrites } from "../internal/channel-state.ts"
import type { AgentStateCacheMutation } from "../internal/state-lock.ts"
import { mkdir, realpath } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { createWasmSqliteClient } from "@vite-hub/internal/runtime/sqlite-wasm"
import { isWebContainer } from "@vite-hub/web-container/env"

import { STATE_DATABASE_NOW as DB_NOW } from "../internal/state-database-clock.ts"
import { parseAgentStateQueueEntry } from "../internal/state-queue.ts"
import { parseAgentWebhookQueueDelivery } from "../internal/webhook-queue.ts"

import type { AgentWebhookQueueDelivery, AgentWebhookQueueLease, AgentWebhookQueueStateAdapter } from "../internal/webhook-queue.ts"

import type { Lock, QueueEntry } from "chat"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { startWalCheckpointer } from "../internal/sqlite-wal-checkpointer.ts"

type MaybePromise<T> = T | Promise<T>

const SQLITE_STATE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000

function untilHostTime(hostTime: number): number {
  return hostTime - Date.now()
}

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
  serializeWebhook(delivery: AgentWebhookQueueDelivery): string
  webhookPayload(value: string): string
  encodeWebhookKey(value: string): string
  decodeWebhookKey(value: string): string
  /** Keeps only the journal identity of a completed webhook delivery. */
  readonly supersededValue: string
  /** Matches the keys of Chat user transcript lists. */
  readonly transcriptKeys: string
  placeholders(statement: string): string
  /** Creates or migrates the tables to the current schema version. */
  migrate(store: { execute: SqliteAgentStateExecutor, tables: AgentStateTables, transaction: <T>(run: (executor: SqliteAgentStateExecutor) => MaybePromise<T>) => Promise<T> }): Promise<void>
}

export type SqliteAgentStateRow = Record<string, unknown>

export interface SqliteAgentStateResult {
  rows?: SqliteAgentStateRow[]
}

export interface SqliteAgentStateExecutor {
  execute: (statement: string, args?: unknown[]) => MaybePromise<SqliteAgentStateResult | SqliteAgentStateRow[] | void>
}

export interface SqliteAgentStateDriver extends SqliteAgentStateExecutor {
  connect?: () => MaybePromise<void>
  disconnect?: () => MaybePromise<void>
  transaction?: <T>(run: (executor: SqliteAgentStateExecutor) => MaybePromise<T>) => MaybePromise<T>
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

export interface LibsqlAgentStateClient {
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

function randomToken(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function tableName(prefix: string, name: string): string {
  const candidate = `${prefix}${name}`
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(candidate)) {
    throw agentDiagnostics.AGENT_R0849({ message: `[vitehub] Invalid SQLite Agent State table name "${candidate}". Use an alphanumeric tablePrefix.` })
  }
  return candidate
}

function createTables(prefix = "vitehub_agent_state_"): AgentStateTables {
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

function rows(result: SqliteAgentStateResult | SqliteAgentStateRow[] | void): SqliteAgentStateRow[] {
  if (Array.isArray(result)) return result
  if (Array.isArray(result?.rows)) return result.rows
  return []
}

function numberValue(value: unknown): number {
  return typeof value === "bigint" ? Number(value) : Number(value || 0)
}

async function execute(executor: SqliteAgentStateExecutor, statement: string, args: unknown[] = []): Promise<SqliteAgentStateRow[]> {
  return rows(await executor.execute(statement, args))
}

function isSqliteBusy(error: unknown): boolean {
  let current = error
  while (current && typeof current === "object") {
    // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
    if ((current as { code?: unknown }).code === "SQLITE_BUSY") return true
    // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
    current = (current as { cause?: unknown }).cause
  }
  return false
}

async function retrySqliteBusy<T>(operation: () => Promise<T>, timeoutMs?: number): Promise<T> {
  const deadline = timeoutMs === undefined ? undefined : Date.now() + timeoutMs
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      if (!isSqliteBusy(error) || (deadline === undefined ? attempt >= 7 : Date.now() >= deadline)) throw error
      await new Promise((resolve) => setTimeout(resolve, Math.min(deadline === undefined ? 50 : 250, 2 ** attempt)))
    }
  }
}

async function migrateSqliteTables({ execute: driver, tables, transaction }: Parameters<AgentStateSqlDialect["migrate"]>[0]): Promise<void> {
  // A current database does not need a write transaction just to read its
  // schema version. Keeping reconnects read-only avoids holding a libSQL
  // statement open while a large on-disk database is being opened.
  let currentVersion = 0
  try {
    const rows = await execute(driver, `SELECT COALESCE(MAX(version), 0) as version FROM ${tables.schemaVersion}`)
    currentVersion = numberValue(rows[0]?.version)
    if (currentVersion >= 5) return
  } catch (error) {
    if (!(error instanceof Error) || !/no such table/i.test(error.message)) throw error
  }
  await transaction(async (tx) => {
    await execute(tx, `CREATE TABLE IF NOT EXISTS ${tables.schemaVersion} (version INTEGER PRIMARY KEY)`)
    const versionRows = await execute(tx, `SELECT COALESCE(MAX(version), 0) as version FROM ${tables.schemaVersion}`)
    const version = numberValue(versionRows[0]?.version)
    if (version < 1) {
      await execute(tx, `CREATE TABLE IF NOT EXISTS ${tables.subscriptions} (thread_id TEXT PRIMARY KEY)`)
      await execute(tx, `CREATE TABLE IF NOT EXISTS ${tables.locks} (thread_id TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL)`)
      await execute(tx, `CREATE TABLE IF NOT EXISTS ${tables.cache} (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)`)
      await execute(tx, `CREATE INDEX IF NOT EXISTS idx_${tables.locks}_expires ON ${tables.locks}(expires_at)`)
      await execute(tx, `CREATE INDEX IF NOT EXISTS idx_${tables.cache}_expires ON ${tables.cache}(expires_at) WHERE expires_at IS NOT NULL`)
      await execute(tx, `INSERT INTO ${tables.schemaVersion} (version) VALUES (1)`)
    }
    if (version < 2) {
      await execute(
        tx,
        `CREATE TABLE IF NOT EXISTS ${tables.queue} (id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, value TEXT NOT NULL, enqueued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
      )
      await execute(tx, `CREATE INDEX IF NOT EXISTS idx_${tables.queue}_thread ON ${tables.queue}(thread_id, id)`)
      await execute(tx, `CREATE INDEX IF NOT EXISTS idx_${tables.queue}_expires ON ${tables.queue}(expires_at)`)
      await execute(
        tx,
        `CREATE TABLE IF NOT EXISTS ${tables.lists} (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, value TEXT NOT NULL, expires_at INTEGER)`,
      )
      await execute(tx, `CREATE INDEX IF NOT EXISTS idx_${tables.lists}_key ON ${tables.lists}(key, id)`)
      await execute(tx, `CREATE INDEX IF NOT EXISTS idx_${tables.lists}_expires ON ${tables.lists}(expires_at) WHERE expires_at IS NOT NULL`)
      await execute(tx, `INSERT INTO ${tables.schemaVersion} (version) VALUES (2)`)
    }
    if (version < 3) {
      await execute(
        tx,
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
        UNIQUE (scope, delivery_id)
      )`,
      )
      await execute(tx, `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_claim ON ${tables.webhookQueue}(scope, status, available_at, id)`)
      await execute(
        tx,
        `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_group ON ${tables.webhookQueue}(concurrency_group, status, lease_expires_at)`,
      )
      await execute(
        tx,
        `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_key ON ${tables.webhookQueue}(concurrency_key, status, lease_expires_at) WHERE concurrency_key IS NOT NULL`,
      )
      await execute(tx, `INSERT INTO ${tables.schemaVersion} (version) VALUES (3)`)
      await execute(tx, `INSERT INTO ${tables.schemaVersion} (version) VALUES (4)`)
    } else if (version < 4) {
      const migratedWebhookQueue = `${tables.webhookQueue}_v4`
      await execute(
        tx,
        `CREATE TABLE ${migratedWebhookQueue} (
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
        UNIQUE (scope, delivery_id)
      )`,
      )
      await execute(
        tx,
        `INSERT INTO ${migratedWebhookQueue} (
        scope, delivery_id, value, concurrency_group, concurrency_key, concurrency_limit,
        lease_ttl_ms, status, enqueued_at, available_at, attempts, lease_token, lease_expires_at
      ) SELECT
        scope, delivery_id, value, concurrency_group, concurrency_key, concurrency_limit,
        lease_ttl_ms, status, enqueued_at, available_at, attempts, lease_token, lease_expires_at
      FROM ${tables.webhookQueue} ORDER BY enqueued_at ASC, rowid ASC`,
      )
      await execute(tx, `DROP TABLE ${tables.webhookQueue}`)
      await execute(tx, `ALTER TABLE ${migratedWebhookQueue} RENAME TO ${tables.webhookQueue}`)
      await execute(tx, `CREATE INDEX idx_${tables.webhookQueue}_claim ON ${tables.webhookQueue}(scope, status, available_at, id)`)
      await execute(tx, `CREATE INDEX idx_${tables.webhookQueue}_group ON ${tables.webhookQueue}(concurrency_group, status, lease_expires_at)`)
      await execute(
        tx,
        `CREATE INDEX idx_${tables.webhookQueue}_key ON ${tables.webhookQueue}(concurrency_key, status, lease_expires_at) WHERE concurrency_key IS NOT NULL`,
      )
      await execute(tx, `INSERT INTO ${tables.schemaVersion} (version) VALUES (4)`)
    }
    if (version < 5) {
      await execute(
        tx,
        `CREATE INDEX IF NOT EXISTS idx_${tables.webhookQueue}_active_scope ON ${tables.webhookQueue}(scope) WHERE status != 'completed'`,
      )
      await execute(tx, `INSERT INTO ${tables.schemaVersion} (version) VALUES (5)`)
    }
  })
}

/** The value of a completed webhook delivery whose run failed. Its ID can be queued again. */
const failedWebhookDeliveryValue = `{"failed":true}`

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

export class ViteHubSqliteAgentStateAdapter implements AgentWebhookQueueStateAdapter {
  readonly durable: boolean
  private readonly preserveTranscripts: boolean
  private connected = false
  private connectPromise?: Promise<void>
  private readonly driver: SqliteAgentStateDriver
  private nextCleanupAt = 0
  private readonly tables: AgentStateTables
  private transactionTail: Promise<void> = Promise.resolve()

  private readonly tablePrefix: string
  private readonly dialect: AgentStateSqlDialect

  /** `dialect` is internal. `createPostgresAgentState()` passes the Postgres one. */
  constructor(options: SqliteAgentStateOptions, dialect: AgentStateSqlDialect = sqliteAgentStateDialect) {
    if (!options.driver) {
      throw agentDiagnostics.AGENT_R0850({ message: "[vitehub] SQLite Agent State requires a driver." })
    }
    this.durable = options.durable === true
    this.preserveTranscripts = options.transcripts?.retention === "forever"
    this.driver = options.driver
    this.tablePrefix = options.tablePrefix ?? "vitehub_agent_state_"
    this.tables = createTables(options.tablePrefix)
    this.dialect = dialect
  }

  /**
   * Opens SQL access for tables that `name` owns in this database. Table names start with
   * `tablePrefix`. The extension creates and migrates its own tables, and writes its SQL for `dialect`.
   */
  extension(name: string): SqliteAgentStateExtension {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) {
      throw agentDiagnostics.AGENT_R0849({ message: `[vitehub] Invalid SQLite Agent State extension name "${name}". Use lowercase letters, digits, and underscores.` })
    }
    const tablePrefix = `${this.tablePrefix}${name}_`
    tableName(tablePrefix, "x")
    const executor = (target: SqliteAgentStateExecutor): SqliteAgentStateExtensionExecutor => ({
      execute: async (statement, args = []) => await execute(target, statement, args),
    })
    return {
      dialect: this.dialect.name,
      tablePrefix,
      execute: async (statement, args = []) => {
        await this.connect()
        return await this.serialize(async () => await retrySqliteBusy(async () => await execute(this.driver, statement, args)))
      },
      transaction: async (run) => {
        await this.connect()
        return await retrySqliteBusy(async () => await this.transaction(async tx => await run(executor(tx))))
      },
    }
  }

  async acquireLock(threadId: string, ttlMs: number): Promise<Lock | null> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async (tx) => {
        const expiresAt = Date.now() + ttlMs
        await this.sql(tx, `DELETE FROM ${this.tables.locks} WHERE thread_id = ? AND expires_at <= ${this.dialect.now}`, [threadId])
        const existing = await this.sql(tx, `SELECT 1 FROM ${this.tables.locks} WHERE thread_id = ? LIMIT 1`, [threadId])
        if (existing.length > 0) return null

        const token = randomToken()
        await this.sql(tx, `INSERT INTO ${this.tables.locks} (thread_id, token, expires_at) VALUES (?, ?, ${this.dialect.time})`, [threadId, token, ttlMs])
        return { expiresAt, threadId, token }
      })
    })
  }

  async appendToList(key: string, value: unknown, options?: { maxLength?: number; ttlMs?: number }): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    const transcript = /^(?:chat:.*:)?transcripts:user:/.test(key)
    const ttlMs = this.preserveTranscripts && transcript ? undefined : options?.ttlMs || undefined
    await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.lists} WHERE ${this.expiredList()}`, [key, key])
      // The new row carries the expiry of the whole list, so an append writes one row, not the list.
      await this.sql(tx, `INSERT INTO ${this.tables.lists} (key, value, expires_at) VALUES (?, ?, ${ttlMs ? this.dialect.time : "NULL"})`, [
        key,
        JSON.stringify(value),
        ...(ttlMs ? [ttlMs] : []),
      ])
      if (options?.maxLength != null && options.maxLength > 0) {
        await this.sql(
          tx,
          `DELETE FROM ${this.tables.lists} WHERE key = ? AND id < (
            SELECT id FROM ${this.tables.lists} WHERE key = ? ORDER BY id DESC LIMIT 1 OFFSET ?
          )`,
          [key, key, options.maxLength - 1],
        )
      }
    })
  }

  async cleanupExpiredState(): Promise<void> {
    this.ensureConnected()
    const now = Date.now()
    await this.deleteExpiredRows()
    this.nextCleanupAt = now + SQLITE_STATE_CLEANUP_INTERVAL_MS
  }

  async claimWebhookDelivery(scope: string): Promise<AgentWebhookQueueLease | null> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      const hostNow = Date.now()
      // Admission preserves actively leased work, so an older debounced row may
      // become superseded only after its lease expires. Finalize it before the
      // candidate query excludes superseded rows, otherwise it can remain
      // permanently non-terminal.
      await this.sql(
        tx,
        `UPDATE ${this.tables.webhookQueue} AS candidate
          SET status = CASE WHEN 1 = 1 THEN 'completed' ELSE status END,
              value = ${this.dialect.supersededValue}, lease_token = NULL, lease_expires_at = NULL
          WHERE candidate.scope = ?
            AND candidate.status IN ('running', 'steering', 'notifying')
            AND COALESCE(candidate.lease_expires_at, 0) <= ${this.dialect.now}
            AND ${this.dialect.json("candidate.value", "debounceKey")} IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM ${this.tables.webhookQueue} AS newer
              WHERE newer.scope = candidate.scope AND newer.status != 'completed'
                AND newer.id > candidate.id
                AND ${this.dialect.json("newer.value", "debounceKey")} = ${this.dialect.json("candidate.value", "debounceKey")}
            )`,
        [scope],
      )
      const candidates = await this.sql(
        tx,
        `SELECT candidate.delivery_id, candidate.value, candidate.status, candidate.concurrency_group,
            candidate.concurrency_key, candidate.concurrency_limit, candidate.lease_ttl_ms, candidate.attempts
          FROM ${this.tables.webhookQueue} AS candidate
          WHERE candidate.scope = ? AND candidate.available_at <= ${this.dialect.now}
            AND (candidate.status = 'queued' OR (candidate.status IN ('running', 'steering', 'notifying') AND COALESCE(candidate.lease_expires_at, 0) <= ${this.dialect.now}))
            AND (${this.dialect.json("candidate.value", "debounceKey")} IS NULL OR NOT EXISTS (
              SELECT 1 FROM ${this.tables.webhookQueue} AS newer
              WHERE newer.scope = candidate.scope AND newer.status != 'completed'
                AND newer.id > candidate.id
                AND ${this.dialect.json("newer.value", "debounceKey")} = ${this.dialect.json("candidate.value", "debounceKey")}
            ))
            AND (
              SELECT COUNT(*) FROM ${this.tables.webhookQueue} AS active_group
              WHERE active_group.status = 'running' AND active_group.lease_expires_at > ${this.dialect.now}
                AND active_group.concurrency_group = candidate.concurrency_group
            ) < candidate.concurrency_limit
            AND (
              candidate.concurrency_key IS NULL OR NOT EXISTS (
                SELECT 1 FROM ${this.tables.webhookQueue} AS active_key
                WHERE active_key.status = 'running' AND active_key.lease_expires_at > ${this.dialect.now}
                  AND active_key.concurrency_key = candidate.concurrency_key
              ) AND NOT EXISTS (
                SELECT 1 FROM ${this.tables.locks} AS fence
                WHERE fence.thread_id = ('webhook-fence:' || candidate.concurrency_key)
                  AND fence.expires_at > ${this.dialect.now}
              )
            )
          ORDER BY candidate.id ASC
          LIMIT 1`,
        [scope],
      )
      for (const candidate of candidates) {
        const leaseToken = randomToken()
        const leaseTtlMs = numberValue(candidate.lease_ttl_ms)
        const claimed = await this.sql(
          tx,
          `UPDATE ${this.tables.webhookQueue}
            SET attempts = attempts + CASE WHEN status IN ('running', 'steering') THEN 1 ELSE 0 END,
              status = 'running', lease_token = ?, lease_expires_at = ${this.dialect.time}
            WHERE scope = ? AND delivery_id = ?
              AND (status = 'queued' OR (status IN ('running', 'steering', 'notifying') AND COALESCE(lease_expires_at, 0) <= ${this.dialect.now}))
            RETURNING value`,
          [leaseToken, leaseTtlMs, scope, candidate.delivery_id],
        )
        if (claimed.length === 0 || typeof candidate.value !== "string") continue
        return {
          ...this.parseWebhook(candidate.value),
          attempts: numberValue(candidate.attempts) + (candidate.status === "running" || candidate.status === "steering" ? 1 : 0),
          leaseExpiresAt: hostNow + leaseTtlMs,
          leaseToken,
        }
      }
      return null
    })
  }

  async claimWebhookSteering(delivery: AgentWebhookQueueDelivery, leaseToken: string, leaseExpiresAt: number): Promise<boolean> {
    const inserted = await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(
        async (tx) =>
          await this.sql(
            tx,
            // Postgres does not infer the types of selected parameters from the target columns.
            `INSERT INTO ${this.tables.webhookQueue} (
          scope, delivery_id, value, concurrency_group, concurrency_key, concurrency_limit,
          lease_ttl_ms, status, enqueued_at, available_at, attempts, lease_token, lease_expires_at
        ) SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS BIGINT),
          CAST(? AS BIGINT), 'steering', CAST(? AS BIGINT), ${this.dialect.time}, 0, CAST(? AS TEXT), ${this.dialect.time}
          WHERE NOT EXISTS (
            SELECT 1 FROM ${this.tables.webhookQueue}
            WHERE scope = ? AND concurrency_key = ? AND status = 'queued'
          )
          ON CONFLICT DO NOTHING
          RETURNING delivery_id`,
            [
              delivery.scope,
              delivery.deliveryId,
              this.dialect.serializeWebhook(delivery),
              delivery.concurrencyGroup,
              delivery.concurrencyKey || null,
              delivery.concurrencyLimit,
              delivery.leaseTtlMs,
              delivery.enqueuedAt,
              untilHostTime(delivery.enqueuedAt),
              leaseToken,
              untilHostTime(leaseExpiresAt),
              delivery.scope,
              delivery.concurrencyKey || null,
            ],
          ),
      )
    })
    return inserted.length > 0
  }

  /** Completes a leased delivery. A failed delivery keeps a `failed` mark, so a resend of its ID queues it again. */
  async completeWebhookDelivery(scope: string, deliveryId: string, leaseToken: string): Promise<boolean> {
    const completed = await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async (tx) => {
        const current = await this.sql(tx, `SELECT value FROM ${this.tables.webhookQueue}
          WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering', 'notifying') AND lease_token = ?`, [scope, deliveryId, leaseToken])
        if (current.length === 0 || typeof current[0]?.value !== "string") return []
        const failed = this.parseWebhook(current[0].value).failure !== undefined
        return await this.sql(
          tx,
          `UPDATE ${this.tables.webhookQueue}
          SET status = 'completed', value = ?, lease_token = NULL, lease_expires_at = NULL
          WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering', 'notifying') AND lease_token = ?
          RETURNING delivery_id`,
          [failed ? failedWebhookDeliveryValue : "{}", scope, deliveryId, leaseToken],
        )
      })
    })
    return completed.length > 0
  }

  async beginWebhookFailureNotification(scope: string, deliveryId: string, leaseToken: string): Promise<boolean> {
    const claimed = await retrySqliteBusy(() => this.transaction(async tx => {
      const current = await this.sql(tx, `SELECT value FROM ${this.tables.webhookQueue}
        WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering') AND lease_token = ?`, [scope, deliveryId, leaseToken])
      if (current.length === 0 || typeof current[0]?.value !== "string") return []
      const delivery = this.parseWebhook(current[0].value)
      if (!delivery.failure || delivery.failure.notificationStarted) return []
      delivery.failure.notificationStarted = true
      // Fence dispatch permanently, but retain the lease so finalization can
      // recover even when no state write succeeds after the callback.
      return await this.sql(tx, `UPDATE ${this.tables.webhookQueue}
        SET status = 'notifying', value = ?
        WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering') AND lease_token = ?
        RETURNING delivery_id`, [this.dialect.serializeWebhook(delivery), scope, deliveryId, leaseToken])
    }))
    return claimed.length > 0
  }

  async markWebhookDeliveryFailure(scope: string, deliveryId: string, leaseToken: string, failure: { error: string, attempts: number, invocationStarted?: false, publicErrorCode?: "TIMEOUT" }): Promise<boolean> {
    const marked = await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async tx => {
        const current = await this.sql(tx, `SELECT value FROM ${this.tables.webhookQueue}
          WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering') AND lease_token = ?`, [scope, deliveryId, leaseToken])
        if (current.length === 0 || typeof current[0]?.value !== "string") return []
        const delivery = this.parseWebhook(current[0].value)
        delivery.failure = failure
        return await this.sql(tx, `UPDATE ${this.tables.webhookQueue}
          SET value = ?
          WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering') AND lease_token = ?
          RETURNING delivery_id`, [this.dialect.serializeWebhook(delivery), scope, deliveryId, leaseToken])
      })
    })
    return marked.length > 0
  }

  async connect(): Promise<void> {
    if (this.connectPromise) {
      await this.connectPromise
      return
    }
    if (this.connected) return
    this.connectPromise ??= this.doConnect().finally(() => {
      this.connectPromise = undefined
    })
    await this.connectPromise
  }

  private async doConnect(): Promise<void> {
    await this.driver.connect?.()
    this.connected = true
    try {
      await this.migrate()
      if (this.preserveTranscripts) {
        await this.transaction(tx => this.sql(tx, `UPDATE ${this.tables.lists} SET expires_at = NULL
          WHERE expires_at IS NOT NULL AND (${this.dialect.transcriptKeys})`))
      }
      await this.cleanupExpiredState()
    } catch (error) {
      this.connected = false
      throw error
    }
  }

  async delete(key: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.cache} WHERE key = ?`, [key])
      await this.sql(tx, `DELETE FROM ${this.tables.lists} WHERE key = ?`, [key])
    })
  }

  async dequeue(threadId: string): Promise<QueueEntry | null> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE thread_id = ? AND expires_at <= ${this.dialect.now}`, [threadId])
      const queueRows = await this.sql(tx, `SELECT id, value, expires_at, expires_at - ${this.dialect.now} AS remaining_ms
        FROM ${this.tables.queue} WHERE thread_id = ? AND expires_at > ${this.dialect.now} ORDER BY id ASC LIMIT 1`, [threadId])
      const row = queueRows[0]
      if (!row) return null
      const expiresAt = numberValue(row.expires_at) >= Number.MAX_SAFE_INTEGER
        ? Number.MAX_SAFE_INTEGER
        : Math.min(Date.now() + numberValue(row.remaining_ms), Number.MAX_SAFE_INTEGER)
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE id = ?`, [row.id])
      return typeof row.value === "string" ? { ...parseAgentStateQueueEntry(row.value), expiresAt } : null
    })
  }

  async disconnect(): Promise<void> {
    this.connected = false
    await this.driver.disconnect?.()
  }

  async enqueueWebhookDelivery(delivery: AgentWebhookQueueDelivery, options?: { absoluteAvailableAt?: boolean }): Promise<boolean> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async tx => await this.insertWebhookDelivery(tx, delivery, options?.absoluteAvailableAt))
    })
  }

  async pendingWebhookDeliverySettlements(scope: string): Promise<{ channelDeliveryId: string, deliveryId: string }[]> {
    await this.cleanupExpiredStateIfDue()
    const rows = await this.sql(this.driver,
      `SELECT delivery_id, ${this.dialect.json("value", "channelDeliveryId")} AS channel_delivery_id
        FROM ${this.tables.webhookQueue}
        WHERE scope = ? AND status = 'completed' AND ${this.dialect.json("value", "channelDeliveryId")} IS NOT NULL
        ORDER BY id ASC`, [scope])
    return rows.flatMap(row => typeof row.delivery_id === "string" && typeof row.channel_delivery_id === "string"
      ? [{ channelDeliveryId: this.dialect.decodeWebhookKey(row.channel_delivery_id), deliveryId: row.delivery_id }]
      : [])
  }

  async completeWebhookDeliverySettlement(scope: string, deliveryId: string): Promise<void> {
    await retrySqliteBusy(async () => await this.transaction(async tx => {
      await this.sql(tx, `UPDATE ${this.tables.webhookQueue} SET value = '{}' WHERE scope = ? AND delivery_id = ? AND status = 'completed'`, [scope, deliveryId])
    }))
  }

  /**
   * In one transaction: throws unless every lock is still held, queues `delivery` unless its ID is already queued,
   * and applies `mutations` only when the delivery is newly queued. Returns whether `delivery` was newly queued (`true` without one).
   */
  async commitWebhookState(writes: AgentChannelStateWrites): Promise<boolean> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async (tx) => {
        for (const lock of writes.locks) {
          const held = await this.sql(tx, `SELECT 1 FROM ${this.tables.locks} WHERE thread_id = ? AND token = ? AND expires_at > ${this.dialect.now}`, [lock.threadId, lock.token])
          if (held.length === 0) throw agentDiagnostics.AGENT_STATE_LOCK_EXPIRED({ key: lock.threadId })
        }
        const queued = writes.delivery ? await this.insertWebhookDelivery(tx, writes.delivery) : true
        if (queued) {
          for (const mutation of writes.mutations) {
            if (mutation.type === "delete") await this.sql(tx, `DELETE FROM ${this.tables.cache} WHERE key = ?`, [mutation.key])
            else await this.sql(tx, `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, NULL) ${this.cacheUpsert}`, [mutation.key, JSON.stringify(mutation.value)])
          }
        }
        return queued
      })
    })
  }

  async cancelWebhookDeliveries(scope: string, debounceKey: string): Promise<AgentWebhookQueueDelivery[]> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async (tx) => {
        const cancelled = await this.sql(
          tx,
          `SELECT value FROM ${this.tables.webhookQueue}
            WHERE scope = ? AND status = 'queued' AND ${this.dialect.json("value", "debounceKey")} = ?`,
          [scope, this.dialect.encodeWebhookKey(debounceKey)],
        )
        await this.sql(
          tx,
          `UPDATE ${this.tables.webhookQueue}
            SET status = 'completed', value = ${this.dialect.supersededValue}, lease_token = NULL, lease_expires_at = NULL
            WHERE scope = ? AND status = 'queued' AND ${this.dialect.json("value", "debounceKey")} = ?`,
          [scope, this.dialect.encodeWebhookKey(debounceKey)],
        )
        return cancelled.flatMap(row => typeof row.value === "string" ? [this.parseWebhook(row.value)] : [])
      })
    })
  }

  private async insertWebhookDelivery(tx: SqliteAgentStateExecutor, delivery: AgentWebhookQueueDelivery, absoluteAvailableAt = false): Promise<boolean> {
    const debounceKey = delivery.debounceKey
    if (debounceKey) {
      // A newer delivery permanently supersedes older deliveries with the same key.
      // Finalize queued work at admission. Active work keeps its lease; an expired
      // active lease is safe to finalize so it cannot remain orphaned forever.
      await this.sql(
        tx,
        `UPDATE ${this.tables.webhookQueue}
          SET status = 'completed', value = ${this.dialect.supersededValue}, lease_token = NULL, lease_expires_at = NULL
          WHERE scope = ? AND delivery_id != ? AND ${this.dialect.json("value", "debounceKey")} = ?
            AND (status = 'queued' OR (status IN ('running', 'steering', 'notifying') AND lease_expires_at <= ${this.dialect.now}))`,
        [delivery.scope, delivery.deliveryId, this.dialect.encodeWebhookKey(debounceKey)],
      )
    }
    const availableAt = delivery.availableAt ?? delivery.enqueuedAt
    const inserted = await this.sql(
      tx,
      `INSERT INTO ${this.tables.webhookQueue} (
        scope, delivery_id, value, concurrency_group, concurrency_key, concurrency_limit,
        lease_ttl_ms, status, enqueued_at, available_at, attempts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ${absoluteAvailableAt ? "?" : this.dialect.time}, 0)
      ON CONFLICT (scope, delivery_id) DO UPDATE SET
        value = excluded.value, concurrency_group = excluded.concurrency_group, concurrency_key = excluded.concurrency_key,
        concurrency_limit = excluded.concurrency_limit, lease_ttl_ms = excluded.lease_ttl_ms, status = 'queued',
        enqueued_at = excluded.enqueued_at, available_at = excluded.available_at, attempts = 0, lease_token = NULL, lease_expires_at = NULL
      WHERE ${this.tables.webhookQueue}.status = 'completed' AND ${this.tables.webhookQueue}.value = ?
      RETURNING delivery_id`,
      [
        delivery.scope,
        delivery.deliveryId,
        this.dialect.serializeWebhook(delivery),
        delivery.concurrencyGroup,
        delivery.concurrencyKey || null,
        delivery.concurrencyLimit,
        delivery.leaseTtlMs,
        delivery.enqueuedAt,
        absoluteAvailableAt ? availableAt : untilHostTime(availableAt),
        failedWebhookDeliveryValue,
      ],
    )
    return inserted.length > 0
  }

  async enqueue(threadId: string, entry: QueueEntry, maxSize: number): Promise<number> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE thread_id = ? AND expires_at <= ${this.dialect.now}`, [threadId])
      await this.insertQueueEntry(tx, threadId, entry)
      await this.sql(
        tx,
        `DELETE FROM ${this.tables.queue} WHERE thread_id = ? AND id NOT IN (
          SELECT id FROM ${this.tables.queue} WHERE thread_id = ? ORDER BY id DESC LIMIT ?
        )`,
        [threadId, threadId, maxSize],
      )
      const countRows = await this.sql(tx, `SELECT COUNT(*) as count FROM ${this.tables.queue} WHERE thread_id = ?`, [threadId])
      return numberValue(countRows[0]?.count)
    })
  }

  async queuePeek(threadId: string): Promise<QueueEntry | null> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE thread_id = ? AND expires_at <= ${this.dialect.now}`, [threadId])
      const queue = await this.sql(tx, `SELECT value FROM ${this.tables.queue} WHERE thread_id = ? ORDER BY id ASC LIMIT 1`, [threadId])
      return typeof queue[0]?.value === "string" ? parseAgentStateQueueEntry(queue[0].value) : null
    })
  }

  async queueReplaceHead(threadId: string, expected: QueueEntry | null, replacement: QueueEntry[], maxSize: number): Promise<boolean> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE thread_id = ? AND expires_at <= ${this.dialect.now}`, [threadId])
      const queue = await this.sql(tx, `SELECT value, expires_at FROM ${this.tables.queue} WHERE thread_id = ? ORDER BY id ASC`, [threadId])
      const current = typeof queue[0]?.value === "string" ? queue[0].value : null
      if (current !== (expected === null ? null : JSON.stringify(expected))) return false
      const retained = queue.slice(expected === null ? 0 : 1).flatMap(row => typeof row.value === "string"
        ? [{ entry: parseAgentStateQueueEntry(row.value), databaseExpiry: numberValue(row.expires_at) }]
        : [])
      const next = [...replacement.map(entry => ({
        entry,
        databaseExpiry: expected && entry.enqueuedAt === expected.enqueuedAt && entry.expiresAt === expected.expiresAt
          ? numberValue(queue[0]?.expires_at)
          : undefined,
      })), ...retained]
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE thread_id = ?`, [threadId])
      for (const { entry, databaseExpiry } of maxSize > 0 ? next.slice(-maxSize) : next) {
        await this.insertQueueEntry(tx, threadId, entry, databaseExpiry)
      }
      return true
    })
  }

  private async insertQueueEntry(tx: SqliteAgentStateExecutor, threadId: string, entry: QueueEntry, databaseExpiry?: number): Promise<void> {
    await this.sql(tx, `INSERT INTO ${this.tables.queue} (thread_id, value, enqueued_at, expires_at) VALUES (?, ?, ?, ${databaseExpiry === undefined ? this.dialect.time : "?"})`, [
      threadId,
      JSON.stringify(entry),
      entry.enqueuedAt,
      databaseExpiry ?? untilHostTime(entry.expiresAt),
    ])
  }

  async extendLock(lock: Lock, ttlMs: number): Promise<boolean> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      const updated = await this.sql(
        tx,
        `UPDATE ${this.tables.locks} SET expires_at = ${this.dialect.time}
          WHERE thread_id = ? AND token = ? AND expires_at > ${this.dialect.now}
          RETURNING thread_id`,
        [ttlMs, lock.threadId, lock.token],
      )
      return updated.length > 0
    })
  }

  async extendWebhookDeliveryLease(scope: string, deliveryId: string, leaseToken: string, ttlMs: number): Promise<boolean> {
    await this.cleanupExpiredStateIfDue()
    const extended = await this.transaction(
      async (tx) =>
        await this.sql(
          tx,
          `UPDATE ${this.tables.webhookQueue} AS candidate SET lease_expires_at = ${this.dialect.time}
        WHERE candidate.scope = ? AND candidate.delivery_id = ? AND candidate.status IN ('running', 'steering')
          AND candidate.lease_token = ?
          AND (
            candidate.status = 'steering' OR candidate.lease_expires_at > ${this.dialect.now} OR (
              (
                SELECT COUNT(*) FROM ${this.tables.webhookQueue} AS active_group
                WHERE active_group.status = 'running' AND active_group.lease_expires_at > ${this.dialect.now}
                  AND active_group.concurrency_group = candidate.concurrency_group
              ) < candidate.concurrency_limit
              AND (
                candidate.concurrency_key IS NULL OR NOT EXISTS (
                  SELECT 1 FROM ${this.tables.webhookQueue} AS active_key
                  WHERE active_key.status = 'running' AND active_key.lease_expires_at > ${this.dialect.now}
                    AND active_key.concurrency_key = candidate.concurrency_key
                )
              )
            )
          )
        RETURNING delivery_id`,
          [ttlMs, scope, deliveryId, leaseToken],
        ),
    )
    return extended.length > 0
  }

  async forceReleaseLock(threadId: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await this.transaction(async (tx) => await this.sql(tx, `DELETE FROM ${this.tables.locks} WHERE thread_id = ?`, [threadId]))
  }

  async get<T = unknown>(
    key: string,
    parse: (value: unknown) => T = (value) => {
      // SAFETY: State values are JSON-compatible and callers may provide a parser when they require a narrower runtime contract.
      return value as T
    },
  ): Promise<T | null> {
    await this.cleanupExpiredStateIfDue()
    const valueRows = await this.sql(this.driver, `SELECT value FROM ${this.tables.cache} WHERE key = ? AND (expires_at IS NULL OR expires_at > ${this.dialect.now})`, [key])
    const value = valueRows[0]?.value
    if (typeof value !== "string") return null
    const parsed: unknown = JSON.parse(value)
    return parse(parsed)
  }

  async getList<T = unknown>(
    key: string,
    parse: (value: unknown) => T = (value) => {
      // SAFETY: State list values are JSON-compatible and callers may provide a parser when they require a narrower runtime contract.
      return value as T
    },
  ): Promise<T[]> {
    await this.cleanupExpiredStateIfDue()
    const valueRows = await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.lists} WHERE ${this.expiredList()}`, [key, key])
      return await this.sql(tx, `SELECT value FROM ${this.tables.lists} WHERE key = ? ORDER BY id ASC`, [key])
    })
    return valueRows.map((row) => {
      const value: unknown = JSON.parse(String(row.value))
      return parse(value)
    })
  }

  /** Reads up to `limit` values of a list after row `after`, oldest first. Each `cursor` is the row's position. */
  async getListPage(key: string, after: number, limit: number): Promise<Array<{ cursor: number; value: unknown }>> {
    await this.cleanupExpiredStateIfDue()
    const valueRows = await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.lists} WHERE ${this.expiredList()}`, [key, key])
      return await this.sql(tx, `SELECT id, value FROM ${this.tables.lists} WHERE key = ? AND id > ? ORDER BY id ASC LIMIT ?`, [key, after, limit])
    })
    return valueRows.map(row => ({ cursor: Number(row.id), value: JSON.parse(String(row.value)) as unknown }))
  }

  async isSubscribed(threadId: string): Promise<boolean> {
    await this.cleanupExpiredStateIfDue()
    const subscriptions = await this.sql(this.driver, `SELECT 1 FROM ${this.tables.subscriptions} WHERE thread_id = ? LIMIT 1`, [threadId])
    return subscriptions.length > 0
  }

  async queueDepth(threadId: string): Promise<number> {
    await this.cleanupExpiredStateIfDue()
    const countRows = await this.sql(this.driver, `SELECT COUNT(*) as count FROM ${this.tables.queue} WHERE thread_id = ? AND expires_at > ${this.dialect.now}`, [threadId])
    return numberValue(countRows[0]?.count)
  }

  async mutateWithLock(lock: Lock, mutations: readonly AgentStateCacheMutation[]): Promise<boolean> {
    return await retrySqliteBusy(() => this.transaction(async (tx) => {
      const held = await this.sql(tx, `SELECT 1 FROM ${this.tables.locks} WHERE thread_id = ? AND token = ? AND expires_at > ${this.dialect.now}`, [lock.threadId, lock.token])
      if (held.length === 0) return false
      for (const mutation of mutations) {
        if (mutation.type === "delete") await this.sql(tx, `DELETE FROM ${this.tables.cache} WHERE key = ?`, [mutation.key])
        else await this.sql(tx, `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, NULL) ${this.cacheUpsert}`, [mutation.key, JSON.stringify(mutation.value)])
      }
      return true
    }))
  }

  async releaseLock(lock: Lock): Promise<void> {
    await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      await this.transaction(async (tx) => await this.sql(tx, `DELETE FROM ${this.tables.locks} WHERE thread_id = ? AND token = ?`, [lock.threadId, lock.token]))
    })
  }

  async retryWebhookDelivery(
    scope: string,
    deliveryId: string,
    leaseToken: string,
    availableAt: number,
    options?: { incrementAttempts?: boolean },
  ): Promise<boolean> {
    const retried = await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(
        async (tx) =>
          await this.sql(
            tx,
            `UPDATE ${this.tables.webhookQueue}
        SET status = 'queued', available_at = ${this.dialect.time}, attempts = attempts + ?,
          lease_token = NULL, lease_expires_at = NULL
        WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering') AND lease_token = ?
        RETURNING delivery_id`,
            [untilHostTime(availableAt), options?.incrementAttempts === false ? 0 : 1, scope, deliveryId, leaseToken],
          ),
      )
    })
    return retried.length > 0
  }

  async webhookDeliveries(scope: string): Promise<AgentWebhookQueueDelivery[]> {
    await this.cleanupExpiredStateIfDue()
    const rows = await this.sql(
      this.driver,
      `SELECT value FROM ${this.tables.webhookQueue}
        WHERE scope = ? AND status != 'completed'
        ORDER BY id ASC`,
      [scope],
    )
    return rows.flatMap((row) => (typeof row.value === "string" ? [this.parseWebhook(row.value)] : []))
  }

  async queuedWebhookDeliveries(scope: string): Promise<AgentWebhookQueueDelivery[]> {
    await this.cleanupExpiredStateIfDue()
    const rows = await this.sql(
      this.driver,
      `SELECT value FROM ${this.tables.webhookQueue}
        WHERE scope = ? AND status = 'queued'
        ORDER BY id ASC`,
      [scope],
    )
    return rows.flatMap((row) => (typeof row.value === "string" ? [this.parseWebhook(row.value)] : []))
  }

  async webhookDeliveryScopes(): Promise<string[]> {
    await this.cleanupExpiredStateIfDue()
    const scopeRows = await this.sql(
      this.driver,
      `SELECT DISTINCT scope FROM ${this.tables.webhookQueue}
        WHERE status != 'completed' OR ${this.dialect.json("value", "channelDeliveryId")} IS NOT NULL
        ORDER BY scope ASC`,
    )
    return scopeRows.flatMap((row) => (typeof row.scope === "string" ? [row.scope] : []))
  }

  async set<T = unknown>(key: string, value: T, ttlMs?: number): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await retrySqliteBusy(
      async () =>
        await this.transaction(
          async (tx) =>
            await this.sql(tx, `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, ${ttlMs ? this.dialect.time : "NULL"}) ${this.cacheUpsert}`, [
              key,
              JSON.stringify(value),
              ...(ttlMs ? [ttlMs] : []),
            ]),
        ),
    )
  }

  async setIfNotExists(key: string, value: unknown, ttlMs?: number): Promise<boolean> {
    await this.cleanupExpiredStateIfDue()
    return await retrySqliteBusy(
      async () =>
        await this.transaction(async (tx) => {
          const inserted = await this.sql(
            tx,
            `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, ${ttlMs ? this.dialect.time : "NULL"})
              ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at
                WHERE ${this.tables.cache}.expires_at IS NOT NULL AND ${this.tables.cache}.expires_at <= ${this.dialect.now}
              RETURNING key`,
            [key, JSON.stringify(value), ...(ttlMs ? [ttlMs] : [])],
          )
          return inserted.length > 0
        }),
    )
  }

  async subscribe(threadId: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await this.transaction(async (tx) => await this.sql(tx, `INSERT INTO ${this.tables.subscriptions} (thread_id) VALUES (?) ON CONFLICT DO NOTHING`, [threadId]))
  }

  async unsubscribe(threadId: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await this.transaction(async (tx) => await this.sql(tx, `DELETE FROM ${this.tables.subscriptions} WHERE thread_id = ?`, [threadId]))
  }

  private ensureConnected(): void {
    if (!this.connected) {
      throw agentDiagnostics.AGENT_R0851({ message: "[vitehub] SQLite Agent State is not connected. Call connect() before using state." })
    }
  }

  private async cleanupExpiredStateIfDue(): Promise<void> {
    this.ensureConnected()
    const now = Date.now()
    if (this.nextCleanupAt > now) {
      return
    }
    await this.deleteExpiredRows()
    this.nextCleanupAt = now + SQLITE_STATE_CLEANUP_INTERVAL_MS
  }

  private async deleteExpiredRows(): Promise<void> {
    const cleanup = async (tx: SqliteAgentStateExecutor) => {
      await this.sql(tx, `DELETE FROM ${this.tables.locks} WHERE expires_at <= ${this.dialect.now}`)
      await this.sql(tx, `DELETE FROM ${this.tables.cache} WHERE expires_at IS NOT NULL AND expires_at <= ${this.dialect.now}`)
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE expires_at <= ${this.dialect.now}`)
      await this.sql(tx, `DELETE FROM ${this.tables.lists} WHERE key IN (
        SELECT expired.key FROM ${this.tables.lists} AS expired WHERE expired.expires_at IS NOT NULL AND expired.expires_at <= ${this.dialect.now}
          AND expired.id = (SELECT MAX(id) FROM ${this.tables.lists} WHERE key = expired.key)
      )`)
    }
    if (this.dialect.name === "postgresql") await this.transaction(cleanup)
    else await this.serialize(() => cleanup(this.driver))
  }

  private parseWebhook(value: string): AgentWebhookQueueDelivery {
    return parseAgentWebhookQueueDelivery(this.dialect.webhookPayload(value))
  }

  /**
   * A list expires with its newest row: each append sets the expiry of the whole list, and older rows
   * keep the expiry of their own append. Takes the key twice.
   */
  private expiredList(): string {
    return `key = ? AND (SELECT expires_at FROM ${this.tables.lists} WHERE key = ? ORDER BY id DESC LIMIT 1) <= ${this.dialect.now}`
  }

  private async migrate(): Promise<void> {
    await this.dialect.migrate({ execute: this.driver, tables: this.tables, transaction: async run => await this.transaction(run) })
  }

  private async sql(executor: SqliteAgentStateExecutor, statement: string, args: unknown[] = []): Promise<SqliteAgentStateRow[]> {
    return await execute(executor, this.dialect.placeholders(statement), args)
  }

  /** Replaces the cache row of the same key. */
  private get cacheUpsert(): string {
    return "ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at"
  }

  private async transaction<T>(run: (executor: SqliteAgentStateExecutor) => MaybePromise<T>): Promise<T> {
    return await this.serialize(async () => {
      this.ensureConnected()
      if (this.driver.transaction) {
        return await this.driver.transaction(run)
      }
      await this.sql(this.driver, "BEGIN IMMEDIATE")
      try {
        const result = await run(this.driver)
        await this.sql(this.driver, "COMMIT")
        return result
      } catch (error) {
        await this.sql(this.driver, "ROLLBACK").catch(() => undefined)
        throw error
      }
    })
  }

  private async serialize<T>(run: () => MaybePromise<T>): Promise<T> {
    const previous = this.transactionTail
    let release!: () => void
    this.transactionTail = new Promise((resolve) => (release = resolve))
    await previous
    try {
      return await run()
    } finally {
      release()
    }
  }
}

export function createSqliteAgentState(options: SqliteAgentStateOptions): ViteHubSqliteAgentStateAdapter {
  return new ViteHubSqliteAgentStateAdapter(options)
}

function libsqlExecute(client: Pick<LibsqlAgentStateClient, "execute">): SqliteAgentStateExecutor["execute"] {
  return async (statement, args = []) => await client.execute({ args, sql: statement })
}

// Local libSQL clients can leave native statements busy when independent writers
// contend. Coordinate Agent State transactions across adapters for the same database.
const libsqlWriteTails = new Map<string | LibsqlAgentStateClient, Promise<void>>()

async function serializeLibsqlWrite<T>(key: string | LibsqlAgentStateClient | undefined, run: () => Promise<T>): Promise<T> {
  if (key === undefined) return await run()
  const previous = libsqlWriteTails.get(key)
  let release!: () => void
  const tail = new Promise<void>(resolve => { release = resolve })
  libsqlWriteTails.set(key, tail)
  await previous
  try {
    return await run()
  } finally {
    if (libsqlWriteTails.get(key) === tail) libsqlWriteTails.delete(key)
    release()
  }
}

function libsqlFilePath(url: string | undefined): string | undefined {
  if (!url || !/^file:/i.test(url)) return
  // libSQL accepts relative file: paths, which the standard URL parser does not.
  const path = /^file:\/\//i.test(url)
    ? fileURLToPath(url)
    : decodeURIComponent(url.slice(5).split(/[?#]/, 1)[0]!)
  if (path === ":memory:" || /[?&]mode=memory(?:&|$)/.test(url)) return
  return resolve(path)
}

function libsqlSharedMemoryKey(url: string | undefined): string | undefined {
  if (!url || !/^file:/i.test(url)) return
  const [path, query] = url.slice(5).split("?", 2)
  // libSQL accepts percent-encoded paths and query parameters. SQLite uses
  // the last cache parameter when it occurs more than once.
  if (decodeURIComponent(path!) === ":memory:" && new URLSearchParams(query).getAll("cache").at(-1) === "shared") {
    return "file::memory:?cache=shared"
  }
}

export function createLibsqlAgentState(options: LibsqlAgentStateOptions): ViteHubSqliteAgentStateAdapter {
  if (!options.client && !options.url) {
    throw agentDiagnostics.AGENT_R0852({ message: "[vitehub] libSQL Agent State requires `url` or `client`." })
  }
  const ownsClient = !options.client
  let client: LibsqlAgentStateClient | undefined
  let writeKey: string | LibsqlAgentStateClient | undefined
  let synchronousNormal = false
  let stopCheckpoints: (() => Promise<void>) | undefined
  const openClient = async () => {
    if (options.client) return options.client
    const filePath = libsqlFilePath(options.url)
    if (filePath) {
      const directory = dirname(filePath)
      if (directory && directory !== ".") await mkdir(directory, { recursive: true })
    }
    // A WebContainer cannot load native libSQL. SQLite WASM keeps the file in memory and writes it after each commit, so it has no WAL to configure.
    if (filePath && isWebContainer()) return createWasmSqliteClient({ url: options.url! }) as LibsqlAgentStateClient
    const { createClient } = await import("@libsql/client")
    // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
    const opened = createClient({ authToken: options.authToken, url: options.url! }) as LibsqlAgentStateClient
    if (filePath) {
      try {
        // A retained read snapshot must not block queue and lease commits.
        // Configure only owned persistent files, leaving supplied clients and
        // remote databases under their caller's connection policy.
        // Give legacy readers a startup window to release the exclusive mode-change lock.
        const requested = options.journalMode === "delete" ? "delete" : "wal"
        const result = await retrySqliteBusy(async () => await opened.execute(`PRAGMA journal_mode = ${requested.toUpperCase()}`), 30_000)
        const actual = rows(result)[0]?.journal_mode
        if (actual !== requested) throw agentDiagnostics.AGENT_R0947({ requested, actual: String(actual) })
        synchronousNormal = actual === "wal"
      } catch (error) {
        await opened.close?.()
        throw error
      }
    }
    return opened
  }

  return createSqliteAgentState({
    ...options,
    durable: options.client ? options.durable === true : options.url
      ? !options.url.includes(":memory:") && !/[?&]mode=memory(?:&|$)/.test(options.url) && options.durable !== false
      : options.durable === true,
    driver: {
      async connect() {
        writeKey = options.client ?? libsqlSharedMemoryKey(options.url)
        const path = options.client ? undefined : libsqlFilePath(options.url)
        if (path) {
          await mkdir(dirname(path), { recursive: true })
          writeKey = await realpath(path).catch(async () => join(await realpath(dirname(path)), basename(path)))
        }
        client ||= await serializeLibsqlWrite(writeKey, openClient)
        if (synchronousNormal && typeof writeKey === "string") stopCheckpoints ??= startWalCheckpointer(writeKey)
        if (options.url === ":memory:" || /^file:/i.test(options.url || "")) writeKey ??= client
      },
      async disconnect() {
        const closing = client
        client = undefined
        const stopping = stopCheckpoints
        stopCheckpoints = undefined
        await stopping?.()
        await serializeLibsqlWrite(writeKey, async () => {
          if (ownsClient) await closing?.close?.()
        })
      },
      async execute(statement, args) {
        if (!client) throw agentDiagnostics.AGENT_R0853({ message: "[vitehub] libSQL Agent State is not connected." })
        const connected = client
        return await serializeLibsqlWrite(writeKey, async () => await libsqlExecute(connected)(statement, args))
      },
      async transaction(run) {
        if (!client) throw agentDiagnostics.AGENT_R0854({ message: "[vitehub] libSQL Agent State is not connected." })
        if (!client.transaction) {
          throw agentDiagnostics.AGENT_R0855({ message: "[vitehub] libSQL Agent State clients must support transactions." })
        }
        const connected = client
        return await serializeLibsqlWrite(writeKey, async () => {
          // WAL with synchronous NORMAL syncs at checkpoints instead of on every commit; a commit still
          // survives a process crash. The setting is per connection and cannot change inside a transaction,
          // so it is set on the pooled connection the transaction borrows next.
          if (synchronousNormal) await connected.execute("PRAGMA synchronous = NORMAL")
          const transaction = await connected.transaction("write")
          try {
            const result = await run({ execute: libsqlExecute(transaction) })
            await transaction.commit()
            return result
          } catch (error) {
            await Promise.resolve(transaction.rollback()).catch(() => undefined)
            throw error
          } finally {
            await transaction.close?.()
          }
        })
      },
    },
  })
}
