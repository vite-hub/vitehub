/**
 * SQL-backed Agent State adapter for SQLite, libSQL (local and remote), and Postgres (via dialect injection).
 * Provides atomic locks, batched lock+mutation+read round trips (`acquireLockWith`, `releaseLockWith`),
 * multi-key cache reads (`getMany`), queues, lists, and webhook delivery state.
 * Schema definitions and SQLite migrations live in `./sqlite-schema.ts`.
 */

import type { AgentChannelStateWrites } from "../internal/channel-state.ts"
import type { AcquireLockWithResult, AgentStateCacheMutation } from "../internal/state-lock.ts"
import { retrySqliteBusy } from "../internal/sqlite-busy.ts"
import { parseAgentStateQueueEntry } from "../internal/state-queue.ts"
import { FAILED_WEBHOOK_DELIVERY_VALUE, UNSETTLED_WEBHOOK_VALUE } from "../internal/state-webhook-queue.ts"
import { parseWebhookQueueDelivery } from "@vite-hub/channels/server/internal"

import type { WebhookQueueDelivery, WebhookQueueLease, WebhookQueueStateAdapter } from "@vite-hub/channels/server/internal"

import type { Lock, QueueEntry } from "chat"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { createLibsqlAgentStateDriver } from "./libsql-driver.ts"
import {
  createTables,
  execute,
  numberValue,
  rows,
  sqliteAgentStateDialect,
  tableName,
  type AgentStateSqlDialect,
  type AgentStateTables,
  type LibsqlAgentStateClient,
  type LibsqlAgentStateOptions,
  type MaybePromise,
  type SqliteAgentStateBatchStatement,
  type SqliteAgentStateDriver,
  type SqliteAgentStateExecutor,
  type SqliteAgentStateExtension,
  type SqliteAgentStateExtensionExecutor,
  type SqliteAgentStateOptions,
  type SqliteAgentStateResult,
  type SqliteAgentStateRow,
} from "./sqlite-schema.ts"

export {
  sqliteAgentStateDialect,
  type AgentStateSqlDialect,
  type AgentStateTables,
  type LibsqlAgentStateClient,
  type LibsqlAgentStateOptions,
  type SqliteAgentStateBatchStatement,
  type SqliteAgentStateDriver,
  type SqliteAgentStateExecutor,
  type SqliteAgentStateExtension,
  type SqliteAgentStateExtensionExecutor,
  type SqliteAgentStateOptions,
  type SqliteAgentStateResult,
  type SqliteAgentStateRow,
}

const SQLITE_STATE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000
const SQLITE_STATE_READ_CHUNK_SIZE = 90

function untilHostTime(hostTime: number): number {
  return hostTime - Date.now()
}

function randomToken(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export class ViteHubSqliteAgentStateAdapter implements WebhookQueueStateAdapter {
  readonly durable: boolean
  private readonly preserveTranscripts: boolean
  private connected = false
  private connectPromise?: Promise<void>
  private readonly driver: SqliteAgentStateDriver
  private nextCleanupAt = 0
  private cleanupTail: Promise<void> = Promise.resolve()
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
      const expiresAt = Date.now() + ttlMs
      const token = randomToken()
      const acquired = await this.executeWrite(
        `INSERT INTO ${this.tables.locks} (thread_id, token, expires_at) VALUES (?, ?, ${this.dialect.time})
          ON CONFLICT (thread_id) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
            WHERE ${this.tables.locks}.expires_at <= ${this.dialect.now}
          RETURNING thread_id`,
        [threadId, token, ttlMs],
        `lock:${threadId}`,
      )
      return acquired.length > 0 ? { expiresAt, threadId, token } : null
    })
  }

  async acquireLockWith(
    threadId: string,
    ttlMs: number,
    mutations: readonly AgentStateCacheMutation[],
    keys: readonly string[],
    onContentionMutations?: readonly AgentStateCacheMutation[],
  ): Promise<AcquireLockWithResult> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      const expiresAt = Date.now() + ttlMs
      const token = randomToken()
      const acquireSql = `INSERT INTO ${this.tables.locks} (thread_id, token, expires_at) VALUES (?, ?, ${this.dialect.time})
        ON CONFLICT (thread_id) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
          WHERE ${this.tables.locks}.expires_at <= ${this.dialect.now}
        RETURNING thread_id`
      const contention = onContentionMutations ?? []
      if (this.dialect.name === "sqlite" && this.driver.batch) {
        const lockExists = `EXISTS (SELECT 1 FROM ${this.tables.locks} WHERE thread_id = ? AND token = ?)`
        const lockMissing = `NOT ${lockExists}`
        const readStatements = this.cacheReadStatements(keys, lockExists, [threadId, token])
        const statements: SqliteAgentStateBatchStatement[] = [
          { args: [threadId, token, ttlMs], sql: acquireSql },
          ...mutations.map(mutation => this.guardedCacheMutationStatement(mutation, lockExists, [threadId, token])),
          ...contention.map(mutation => this.guardedCacheMutationStatement(mutation, lockMissing, [threadId, token])),
          ...readStatements,
        ]
        const results = await this.batch(statements, "write")
        if ((results[0]?.length ?? 0) === 0) {
          return contention.length > 0 ? { contentionApplied: true, lock: null, values: [] } : { lock: null, values: [] }
        }
        const lock = { expiresAt, threadId, token }
        try {
          return { lock, values: this.mapCacheReadResults(keys, results.slice(1 + mutations.length + contention.length)) }
        } catch (error) {
          await this.releaseLock(lock).catch(() => undefined)
          throw error
        }
      }
      return await this.transaction(async (tx) => {
        const acquired = await this.sql(tx, acquireSql, [threadId, token, ttlMs])
        if (acquired.length === 0) {
          for (const mutation of contention) await this.applyCacheMutation(tx, mutation)
          return contention.length > 0 ? { contentionApplied: true, lock: null, values: [] } : { lock: null, values: [] }
        }
        for (const mutation of mutations) await this.applyCacheMutation(tx, mutation)
        return {
          lock: { expiresAt, threadId, token },
          values: await this.readManyCacheKeys(tx, keys),
        }
      })
    })
  }

  async releaseLockWith(
    lock: Lock,
    mutations: readonly AgentStateCacheMutation[],
    keys: readonly string[],
  ): Promise<{ committed: boolean, values: unknown[] }> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      if (this.dialect.name === "sqlite" && this.driver.batch) {
        const lockHeld = `EXISTS (SELECT 1 FROM ${this.tables.locks} WHERE thread_id = ? AND token = ? AND expires_at = ${Number.MAX_SAFE_INTEGER})`
        const readStatements = this.cacheReadStatements(keys)
        const statements: SqliteAgentStateBatchStatement[] = [
          {
            args: [lock.threadId, lock.token],
            sql: `UPDATE ${this.tables.locks} SET expires_at = ${Number.MAX_SAFE_INTEGER}
              WHERE thread_id = ? AND token = ? AND expires_at > ${this.dialect.now}
              RETURNING thread_id`,
          },
          ...mutations.map(mutation => this.guardedCacheMutationStatement(mutation, lockHeld, [lock.threadId, lock.token])),
          { args: [lock.threadId, lock.token], sql: `DELETE FROM ${this.tables.locks} WHERE thread_id = ? AND token = ?` },
          ...readStatements,
        ]
        const results = await this.batch(statements, "write")
        return {
          committed: (results[0]?.length ?? 0) > 0,
          values: this.mapCacheReadResults(keys, results.slice(2 + mutations.length)),
        }
      }
      return await this.transaction(async (tx) => {
        const held = await this.sql(
          tx,
          `SELECT 1 FROM ${this.tables.locks} WHERE thread_id = ? AND token = ? AND expires_at > ${this.dialect.now}`,
          [lock.threadId, lock.token],
        )
        const committed = held.length > 0
        if (committed) {
          for (const mutation of mutations) await this.applyCacheMutation(tx, mutation)
        }
        await this.sql(tx, `DELETE FROM ${this.tables.locks} WHERE thread_id = ? AND token = ?`, [lock.threadId, lock.token])
        return { committed, values: await this.readManyCacheKeys(tx, keys) }
      })
    }).catch(async (error: unknown) => {
      await this.releaseLock(lock).catch(() => undefined)
      throw error
    })
  }

  async appendToList(key: string, value: unknown, options?: { maxLength?: number; ttlMs?: number }): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    const transcript = /^(?:chat:.*:)?transcripts:user:/.test(key)
    const ttlMs = this.preserveTranscripts && transcript ? undefined : options?.ttlMs || undefined
    await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.lists} WHERE ${this.expiredList()}`, [key, key])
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
    }, `key:${key}`)
  }

  async cleanupExpiredState(): Promise<void> {
    this.ensureConnected()
    const now = Date.now()
    await this.deleteExpiredRows()
    this.nextCleanupAt = now + SQLITE_STATE_CLEANUP_INTERVAL_MS
  }

  async claimWebhookDelivery(scope: string): Promise<WebhookQueueLease | null> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      const hostNow = Date.now()
      await this.sql(
        tx,
        `UPDATE ${this.tables.webhookQueue} AS candidate
          SET status = CASE WHEN 1 = 1 THEN 'completed' ELSE status END,
              value = ${this.dialect.supersededValue}, lease_token = NULL, lease_expires_at = NULL
          WHERE candidate.scope = ? AND candidate.status != 'completed'
            AND candidate.status IN ('running', 'steering', 'notifying')
            AND COALESCE(candidate.lease_expires_at, 0) <= ${this.dialect.now}
            AND ${this.dialect.json("candidate.value", "debounceKey")} IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM ${this.tables.webhookQueue} AS newer
              WHERE newer.scope = candidate.scope AND newer.status != 'completed'
                AND ${this.dialect.json("newer.value", "debounceKey")} IS NOT NULL
                AND ${this.dialect.json("newer.value", "debounceKey")} = ${this.dialect.json("candidate.value", "debounceKey")}
                AND newer.id > candidate.id
            )`,
        [scope],
      )
      const candidates = await this.sql(
        tx,
        `SELECT candidate.delivery_id, candidate.value, candidate.status, candidate.concurrency_group,
            candidate.concurrency_key, candidate.concurrency_limit, candidate.lease_ttl_ms, candidate.attempts
          FROM ${this.tables.webhookQueue} AS candidate
          WHERE candidate.scope = ? AND candidate.status != 'completed' AND candidate.available_at <= ${this.dialect.now}
            AND (candidate.status = 'queued' OR (candidate.status IN ('running', 'steering', 'notifying') AND COALESCE(candidate.lease_expires_at, 0) <= ${this.dialect.now}))
            AND (${this.dialect.json("candidate.value", "debounceKey")} IS NULL OR NOT EXISTS (
              SELECT 1 FROM ${this.tables.webhookQueue} AS newer
              WHERE newer.scope = candidate.scope AND newer.status != 'completed'
                AND ${this.dialect.json("newer.value", "debounceKey")} IS NOT NULL
                AND ${this.dialect.json("newer.value", "debounceKey")} = ${this.dialect.json("candidate.value", "debounceKey")}
                AND newer.id > candidate.id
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
    }, "webhook")
  }

  async claimWebhookSteering(delivery: WebhookQueueDelivery, leaseToken: string, leaseExpiresAt: number): Promise<boolean> {
    const inserted = await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.executeWrite(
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
        "webhook",
      )
    })
    return inserted.length > 0
  }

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
          [failed ? FAILED_WEBHOOK_DELIVERY_VALUE : "{}", scope, deliveryId, leaseToken],
        )
      }, "webhook")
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
      return await this.sql(tx, `UPDATE ${this.tables.webhookQueue}
        SET status = 'notifying', value = ?
        WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering') AND lease_token = ?
        RETURNING delivery_id`, [this.dialect.serializeWebhook(delivery), scope, deliveryId, leaseToken])
    }, "webhook"))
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
      }, "webhook")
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
        await this.executeWrite(`UPDATE ${this.tables.lists} SET expires_at = NULL
          WHERE expires_at IS NOT NULL AND (${this.dialect.transcriptKeys})`)
      }
      await this.cleanupExpiredState()
    } catch (error) {
      this.connected = false
      throw error
    }
  }

  async delete(key: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    if (this.dialect.name === "sqlite" && this.driver.batch) {
      await this.batch([
        { args: [key], sql: `DELETE FROM ${this.tables.cache} WHERE key = ?` },
        { args: [key], sql: `DELETE FROM ${this.tables.lists} WHERE key = ?` },
      ], "write")
      return
    }
    await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.cache} WHERE key = ?`, [key])
      await this.sql(tx, `DELETE FROM ${this.tables.lists} WHERE key = ?`, [key])
    }, `key:${key}`)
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
    }, `queue:${threadId}`)
  }

  async disconnect(): Promise<void> {
    this.connected = false
    await this.driver.disconnect?.()
  }

  async enqueueWebhookDelivery(delivery: WebhookQueueDelivery, options?: { absoluteAvailableAt?: boolean }): Promise<boolean> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async tx => await this.insertWebhookDelivery(tx, delivery, options?.absoluteAvailableAt), "webhook")
    })
  }

  async pendingWebhookDeliverySettlements(scope: string): Promise<{ channelDeliveryId: string, deliveryId: string }[]> {
    await this.cleanupExpiredStateIfDue()
    const rows = await this.sql(this.driver,
      `SELECT delivery_id, ${this.dialect.json("value", "channelDeliveryId")} AS channel_delivery_id
        FROM ${this.tables.webhookQueue}
        WHERE scope = ? AND status = 'completed' AND ${UNSETTLED_WEBHOOK_VALUE} AND ${this.dialect.json("value", "channelDeliveryId")} IS NOT NULL
        ORDER BY id ASC`, [scope])
    return rows.flatMap(row => typeof row.delivery_id === "string" && typeof row.channel_delivery_id === "string"
      ? [{ channelDeliveryId: this.dialect.decodeWebhookKey(row.channel_delivery_id), deliveryId: row.delivery_id }]
      : [])
  }

  async completeWebhookDeliverySettlement(scope: string, deliveryId: string): Promise<void> {
    await retrySqliteBusy(async () => {
      await this.executeWrite(`UPDATE ${this.tables.webhookQueue} SET value = '{}' WHERE scope = ? AND delivery_id = ? AND status = 'completed'`, [scope, deliveryId], "webhook")
    })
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
            else await this.sql(tx, `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, ${mutation.ttlMs ? this.dialect.time : "NULL"}) ${this.cacheUpsert}`, [mutation.key, JSON.stringify(mutation.value), ...(mutation.ttlMs ? [mutation.ttlMs] : [])])
          }
        }
        return queued
      })
    })
  }

  async cancelWebhookDeliveries(scope: string, debounceKey: string): Promise<WebhookQueueDelivery[]> {
    return await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      return await this.transaction(async (tx) => {
        const cancelled = await this.sql(
          tx,
          `SELECT value FROM ${this.tables.webhookQueue}
            WHERE scope = ? AND status = 'queued' AND status != 'completed'
              AND ${this.dialect.json("value", "debounceKey")} IS NOT NULL
              AND ${this.dialect.json("value", "debounceKey")} = ?`,
          [scope, this.dialect.encodeWebhookKey(debounceKey)],
        )
        await this.sql(
          tx,
          `UPDATE ${this.tables.webhookQueue}
            SET status = 'completed', value = ${this.dialect.supersededValue}, lease_token = NULL, lease_expires_at = NULL
            WHERE scope = ? AND status = 'queued' AND status != 'completed'
              AND ${this.dialect.json("value", "debounceKey")} IS NOT NULL
              AND ${this.dialect.json("value", "debounceKey")} = ?`,
          [scope, this.dialect.encodeWebhookKey(debounceKey)],
        )
        return cancelled.flatMap(row => typeof row.value === "string" ? [this.parseWebhook(row.value)] : [])
      }, "webhook")
    })
  }

  private async insertWebhookDelivery(tx: SqliteAgentStateExecutor, delivery: WebhookQueueDelivery, absoluteAvailableAt = false): Promise<boolean> {
    const availableAt = delivery.availableAt ?? delivery.enqueuedAt
    await this.sql(
      tx,
      `DELETE FROM ${this.tables.webhookQueue} WHERE scope = ? AND delivery_id = ? AND status = 'completed' AND value = ?`,
      [delivery.scope, delivery.deliveryId, FAILED_WEBHOOK_DELIVERY_VALUE],
    )
    const inserted = await this.sql(
      tx,
      `INSERT INTO ${this.tables.webhookQueue} (
        scope, delivery_id, value, concurrency_group, concurrency_key, concurrency_limit,
        lease_ttl_ms, status, enqueued_at, available_at, attempts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ${absoluteAvailableAt ? "?" : this.dialect.time}, 0) ON CONFLICT DO NOTHING RETURNING delivery_id`,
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
      ],
    )
    if (inserted.length === 0) return false
    if (delivery.debounceKey) {
      await this.sql(
        tx,
        `UPDATE ${this.tables.webhookQueue}
          SET status = 'completed', value = ${this.dialect.supersededValue}, lease_token = NULL, lease_expires_at = NULL
          WHERE scope = ? AND delivery_id != ? AND status != 'completed'
            AND ${this.dialect.json("value", "debounceKey")} IS NOT NULL
            AND ${this.dialect.json("value", "debounceKey")} = ?
            AND (status = 'queued' OR (status IN ('running', 'steering', 'notifying') AND lease_expires_at <= ${this.dialect.now}))`,
        [delivery.scope, delivery.deliveryId, this.dialect.encodeWebhookKey(delivery.debounceKey)],
      )
    }
    return true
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
    }, `queue:${threadId}`)
  }

  async queuePeek(threadId: string): Promise<QueueEntry | null> {
    await this.cleanupExpiredStateIfDue()
    return await this.transaction(async (tx) => {
      await this.sql(tx, `DELETE FROM ${this.tables.queue} WHERE thread_id = ? AND expires_at <= ${this.dialect.now}`, [threadId])
      const queue = await this.sql(tx, `SELECT value FROM ${this.tables.queue} WHERE thread_id = ? ORDER BY id ASC LIMIT 1`, [threadId])
      return typeof queue[0]?.value === "string" ? parseAgentStateQueueEntry(queue[0].value) : null
    }, `queue:${threadId}`)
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
    }, `queue:${threadId}`)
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
    const updated = await this.executeWrite(
      `UPDATE ${this.tables.locks} SET expires_at = ${this.dialect.time}
        WHERE thread_id = ? AND token = ? AND expires_at > ${this.dialect.now}
        RETURNING thread_id`,
      [ttlMs, lock.threadId, lock.token],
      `lock:${lock.threadId}`,
    )
    return updated.length > 0
  }

  async extendWebhookDeliveryLease(scope: string, deliveryId: string, leaseToken: string, ttlMs: number): Promise<boolean> {
    await this.cleanupExpiredStateIfDue()
    const extended = await this.executeWrite(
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
      "webhook",
    )
    return extended.length > 0
  }

  async forceReleaseLock(threadId: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await this.executeWrite(`DELETE FROM ${this.tables.locks} WHERE thread_id = ?`, [threadId], `lock:${threadId}`)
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

  async getMany(keys: readonly string[]): Promise<unknown[]> {
    await this.cleanupExpiredStateIfDue()
    return await this.readManyCacheKeys(this.driver, keys)
  }

  private async listRead<T>(run: () => Promise<T>): Promise<T> {
    return this.dialect.name === "sqlite" ? await this.serialize(run) : await run()
  }

  private async readListRows(statement: string, args: unknown[]) {
    return await this.listRead(() => this.sql(this.driver, statement, args))
  }

  async getList<T = unknown>(
    key: string,
    parse: (value: unknown) => T = (value) => {
      // SAFETY: State list values are JSON-compatible and callers may provide a parser when they require a narrower runtime contract.
      return value as T
    },
  ): Promise<T[]> {
    this.ensureConnected()
    const valueRows = await this.readListRows(
      `SELECT value FROM ${this.tables.lists}
        WHERE key = ?
          AND NOT EXISTS (
            SELECT 1 FROM ${this.tables.lists} AS latest
            WHERE latest.key = ?
              AND latest.id = (SELECT MAX(id) FROM ${this.tables.lists} WHERE key = ?)
              AND latest.expires_at <= ${this.dialect.now}
          )
        ORDER BY id ASC`,
      [key, key, key],
    )
    return valueRows.map((row) => {
      const value: unknown = JSON.parse(String(row.value))
      return parse(value)
    })
  }

  async getLists(keys: readonly string[]): Promise<unknown[][]> {
    this.ensureConnected()
    if (keys.length === 0) return []
    return await this.listRead(() => this.readLists(keys))
  }

  private async readLists(keys: readonly string[]): Promise<unknown[][]> {
    const unique = [...new Set(keys)]
    const statements: SqliteAgentStateBatchStatement[] = []
    for (let offset = 0; offset < unique.length; offset += SQLITE_STATE_READ_CHUNK_SIZE) {
      const chunk = unique.slice(offset, offset + SQLITE_STATE_READ_CHUNK_SIZE)
      const placeholders = chunk.map(() => "?").join(", ")
      statements.push({
        args: chunk,
        sql: `WITH matched AS (
          SELECT id, key, value, expires_at
          FROM ${this.tables.lists}
          WHERE key IN (${placeholders})
        )
        SELECT m.key, m.value
        FROM matched AS m
        JOIN (
          SELECT key, MAX(id) AS max_id
          FROM matched
          GROUP BY key
        ) AS latest ON latest.key = m.key
        JOIN matched AS tail ON tail.id = latest.max_id
        WHERE tail.expires_at IS NULL OR tail.expires_at > ${this.dialect.now}
        ORDER BY m.id ASC`,
      })
    }
    const resultSets = this.dialect.name === "sqlite" && this.driver.batch && statements.length > 1
      ? await this.batch(statements, "read")
      : await (async () => {
          const rowsByChunk: SqliteAgentStateRow[][] = []
          for (const statement of statements) {
            rowsByChunk.push(await this.sql(this.driver, statement.sql, statement.args))
          }
          return rowsByChunk
        })()
    const lists = new Map<string, unknown[]>()
    for (const resultRows of resultSets) {
      for (const row of resultRows) {
        if (typeof row.key !== "string") continue
        const value: unknown = JSON.parse(String(row.value))
        const list = lists.get(row.key)
        if (list) list.push(value)
        else lists.set(row.key, [value])
      }
    }
    return keys.map(key => [...(lists.get(key) ?? [])])
  }

  /** Reads up to `limit` values of a list after row `after`, oldest first. Each `cursor` is the row's position. */
  async getListPage(key: string, after: number, limit: number): Promise<Array<{ cursor: number; value: unknown }>> {
    this.ensureConnected()
    const valueRows = await this.readListRows(
      `SELECT id, value FROM ${this.tables.lists}
        WHERE key = ? AND id > ?
          AND NOT EXISTS (
            SELECT 1 FROM ${this.tables.lists} AS latest
            WHERE latest.key = ?
              AND latest.id = (SELECT MAX(id) FROM ${this.tables.lists} WHERE key = ?)
              AND latest.expires_at <= ${this.dialect.now}
          )
        ORDER BY id ASC LIMIT ?`,
      [key, after, key, key, limit],
    )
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
        else await this.sql(tx, `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, ${mutation.ttlMs ? this.dialect.time : "NULL"}) ${this.cacheUpsert}`, [mutation.key, JSON.stringify(mutation.value), ...(mutation.ttlMs ? [mutation.ttlMs] : [])])
      }
      return true
    }))
  }

  async releaseLock(lock: Lock): Promise<void> {
    await retrySqliteBusy(async () => {
      await this.cleanupExpiredStateIfDue()
      await this.executeWrite(`DELETE FROM ${this.tables.locks} WHERE thread_id = ? AND token = ?`, [lock.threadId, lock.token], `lock:${lock.threadId}`)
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
      return await this.executeWrite(
        `UPDATE ${this.tables.webhookQueue}
        SET status = 'queued', available_at = ${this.dialect.time}, attempts = attempts + ?,
          lease_token = NULL, lease_expires_at = NULL
        WHERE scope = ? AND delivery_id = ? AND status IN ('running', 'steering') AND lease_token = ?
        RETURNING delivery_id`,
        [untilHostTime(availableAt), options?.incrementAttempts === false ? 0 : 1, scope, deliveryId, leaseToken],
        "webhook",
      )
    })
    return retried.length > 0
  }

  async webhookDeliveries(scope: string): Promise<WebhookQueueDelivery[]> {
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

  async queuedWebhookDeliveries(scope: string): Promise<WebhookQueueDelivery[]> {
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
        WHERE (status != 'completed' OR ${UNSETTLED_WEBHOOK_VALUE})
          AND (status != 'completed' OR ${this.dialect.json("value", "channelDeliveryId")} IS NOT NULL)
        ORDER BY scope ASC`,
    )
    return scopeRows.flatMap((row) => (typeof row.scope === "string" ? [row.scope] : []))
  }

  async set<T = unknown>(key: string, value: T, ttlMs?: number): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await retrySqliteBusy(
      async () =>
        await this.executeWrite(
          `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, ${ttlMs ? this.dialect.time : "NULL"}) ${this.cacheUpsert}`,
          [key, JSON.stringify(value), ...(ttlMs ? [ttlMs] : [])],
          `key:${key}`,
        ),
    )
  }

  async setIfNotExists(key: string, value: unknown, ttlMs?: number): Promise<boolean> {
    await this.cleanupExpiredStateIfDue()
    return await retrySqliteBusy(async () => {
      const inserted = await this.executeWrite(
        `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, ${ttlMs ? this.dialect.time : "NULL"})
          ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at
            WHERE ${this.tables.cache}.expires_at IS NOT NULL AND ${this.tables.cache}.expires_at <= ${this.dialect.now}
          RETURNING key`,
        [key, JSON.stringify(value), ...(ttlMs ? [ttlMs] : [])],
        `key:${key}`,
      )
      return inserted.length > 0
    })
  }

  async subscribe(threadId: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await this.executeWrite(`INSERT INTO ${this.tables.subscriptions} (thread_id) VALUES (?) ON CONFLICT DO NOTHING`, [threadId], `sub:${threadId}`)
  }

  async unsubscribe(threadId: string): Promise<void> {
    await this.cleanupExpiredStateIfDue()
    await this.executeWrite(`DELETE FROM ${this.tables.subscriptions} WHERE thread_id = ?`, [threadId], `sub:${threadId}`)
  }

  private ensureConnected(): void {
    if (!this.connected) {
      throw agentDiagnostics.AGENT_R0851({ message: "[vitehub] SQLite Agent State is not connected. Call connect() before using state." })
    }
  }

  private async cleanupExpiredStateIfDue(): Promise<void> {
    this.ensureConnected()
    const now = Date.now()
    if (this.nextCleanupAt > now) return
    const cleanup = this.cleanupTail.then(() => {
      if (this.nextCleanupAt <= now) return this.cleanupExpiredState()
    })
    this.cleanupTail = cleanup.catch(() => undefined)
    await cleanup
  }

  private async deleteExpiredRows(): Promise<void> {
    const { locks, cache, queue, lists } = this.tables
    const statements = [
      ...([[locks, "thread_id"], [cache, "key"], [queue, "id"]] as const).map(
        ([table, column]) =>
          `DELETE FROM ${table} WHERE ${column} IN (
          SELECT ${column} FROM ${table} WHERE expires_at <= ${this.dialect.now} ORDER BY expires_at LIMIT 1000
        ) AND expires_at <= ${this.dialect.now}`,
      ),
      `DELETE FROM ${lists} WHERE id IN (
        SELECT id FROM ${lists} WHERE key IN (
          SELECT expired.key FROM ${lists} AS expired WHERE expired.expires_at <= ${this.dialect.now}
            AND expired.id = (SELECT MAX(id) FROM ${lists} WHERE key = expired.key) LIMIT 1000
        ) ORDER BY key, id LIMIT 1000
      )`,
    ]
    if (this.dialect.name === "sqlite" && this.driver.batch) {
      await this.batch(statements.map(sql => ({ sql })), "write")
      return
    }
    const cleanup = async (tx: SqliteAgentStateExecutor) => {
      for (const statement of statements) await this.sql(tx, statement)
    }
    if (this.dialect.name === "postgresql") await this.transaction(cleanup)
    else await this.serialize(() => cleanup(this.driver))
  }

  private async applyCacheMutation(tx: SqliteAgentStateExecutor, mutation: AgentStateCacheMutation): Promise<void> {
    if (mutation.type === "delete") {
      await this.sql(tx, `DELETE FROM ${this.tables.cache} WHERE key = ?`, [mutation.key])
      return
    }
    await this.sql(
      tx,
      `INSERT INTO ${this.tables.cache} (key, value, expires_at) VALUES (?, ?, ${mutation.ttlMs ? this.dialect.time : "NULL"}) ${this.cacheUpsert}`,
      [mutation.key, JSON.stringify(mutation.value), ...(mutation.ttlMs ? [mutation.ttlMs] : [])],
    )
  }

  private guardedCacheMutationStatement(
    mutation: AgentStateCacheMutation,
    guardSql: string,
    guardArgs: readonly unknown[],
  ): SqliteAgentStateBatchStatement {
    if (mutation.type === "delete") {
      return {
        args: [mutation.key, ...guardArgs],
        sql: `DELETE FROM ${this.tables.cache} WHERE key = ? AND ${guardSql}`,
      }
    }
    return {
      args: [mutation.key, JSON.stringify(mutation.value), ...(mutation.ttlMs ? [mutation.ttlMs] : []), ...guardArgs],
      sql: `INSERT INTO ${this.tables.cache} (key, value, expires_at)
        SELECT ?, ?, ${mutation.ttlMs ? this.dialect.time : "NULL"}
        WHERE ${guardSql}
        ${this.cacheUpsert}`,
    }
  }

  private cacheReadStatements(
    keys: readonly string[],
    guardSql?: string,
    guardArgs: readonly unknown[] = [],
  ): SqliteAgentStateBatchStatement[] {
    if (keys.length === 0) return []
    const unique = [...new Set(keys)]
    const statements: SqliteAgentStateBatchStatement[] = []
    for (let offset = 0; offset < unique.length; offset += SQLITE_STATE_READ_CHUNK_SIZE) {
      const chunk = unique.slice(offset, offset + SQLITE_STATE_READ_CHUNK_SIZE)
      const placeholders = chunk.map(() => "?").join(", ")
      statements.push({
        args: [...chunk, ...guardArgs],
        sql: `SELECT key, value FROM ${this.tables.cache}
          WHERE key IN (${placeholders}) AND (expires_at IS NULL OR expires_at > ${this.dialect.now})${guardSql ? ` AND ${guardSql}` : ""}`,
      })
    }
    return statements
  }

  private mapCacheReadResults(keys: readonly string[], resultSets: readonly SqliteAgentStateRow[][]): unknown[] {
    if (keys.length === 0) return []
    const values = new Map<string, unknown>()
    for (const resultRows of resultSets) {
      for (const row of resultRows) {
        if (typeof row.key === "string" && typeof row.value === "string") {
          values.set(row.key, JSON.parse(row.value))
        }
      }
    }
    return keys.map(key => values.has(key) ? values.get(key) : null)
  }

  private async readManyCacheKeys(executor: SqliteAgentStateExecutor, keys: readonly string[]): Promise<unknown[]> {
    const statements = this.cacheReadStatements(keys)
    if (statements.length === 0) return []
    if (executor === this.driver && this.dialect.name === "sqlite" && this.driver.batch && statements.length > 1) {
      return this.mapCacheReadResults(keys, await this.batch(statements, "read"))
    }
    const resultSets: SqliteAgentStateRow[][] = []
    for (const statement of statements) {
      resultSets.push(await this.sql(executor, statement.sql, statement.args))
    }
    return this.mapCacheReadResults(keys, resultSets)
  }

  private parseWebhook(value: string): WebhookQueueDelivery {
    return parseWebhookQueueDelivery(this.dialect.webhookPayload(value))
  }

  /**
   * A list expires with its newest row: each append sets the expiry of the whole list, and older rows
   * keep the expiry of their own append. Takes the key twice.
   */
  private expiredList(): string {
    return `key = ? AND (SELECT expires_at FROM ${this.tables.lists} WHERE key = ? ORDER BY id DESC LIMIT 1) <= ${this.dialect.now}`
  }

  private async migrate(): Promise<void> {
    await this.dialect.migrate({
      ...(this.dialect.name === "sqlite" && this.driver.batch ? { batch: async (statements, mode) => await this.batch(statements, mode) } : {}),
      execute: this.driver,
      tables: this.tables,
      transaction: async run => await this.transaction(run),
    })
  }

  private async executeWrite(statement: string, args: unknown[] = [], scope?: string): Promise<SqliteAgentStateRow[]> {
    if (this.dialect.name === "postgresql") {
      return await this.transaction(async tx => await this.sql(tx, statement, args), scope)
    }
    return await this.serialize(async () => {
      this.ensureConnected()
      return await this.sql(this.driver, statement, args)
    })
  }

  private async batch(statements: readonly SqliteAgentStateBatchStatement[], mode: "read" | "write" = "write"): Promise<SqliteAgentStateRow[][]> {
    if (statements.length === 0) return []
    const formatted = statements.map(statement => ({ args: statement.args ?? [], sql: this.dialect.placeholders(statement.sql) }))
    const run = async () => {
      this.ensureConnected()
      const results = await this.driver.batch!(formatted, mode)
      return results.map(result => rows(result))
    }
    return mode === "write" ? await this.serialize(run) : await run()
  }

  private async sql(executor: SqliteAgentStateExecutor, statement: string, args: unknown[] = []): Promise<SqliteAgentStateRow[]> {
    return await execute(executor, this.dialect.placeholders(statement), args)
  }

  /** Replaces the cache row of the same key. */
  private get cacheUpsert(): string {
    return "ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at"
  }

  private async transaction<T>(run: (executor: SqliteAgentStateExecutor) => MaybePromise<T>, scope?: string): Promise<T> {
    if (this.dialect.name === "postgresql" && this.driver.transaction) {
      this.ensureConnected()
      return await this.driver.transaction(run, scope)
    }
    return await this.serialize(async () => {
      this.ensureConnected()
      if (this.driver.transaction) {
        return await this.driver.transaction(run, scope)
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

export function createLibsqlAgentState(options: LibsqlAgentStateOptions): ViteHubSqliteAgentStateAdapter {
  const driver = createLibsqlAgentStateDriver(options)
  return createSqliteAgentState({
    ...options,
    durable: options.client ? options.durable === true : options.url
      ? !options.url.includes(":memory:") && !/[?&]mode=memory(?:&|$)/.test(options.url) && options.durable !== false
      : options.durable === true,
    driver,
  })
}
