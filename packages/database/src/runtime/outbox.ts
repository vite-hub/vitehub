/**
 * The transactional outbox of one Database, in the table `vitehub_outbox`. A message saved in a transaction or in a
 * `db.batch()` exists only when that commits, and the commit runs its `onCommit` hook. The rows are the source of
 * truth: a claim holds a message for five minutes, so a process that dies after the commit leaves it for the next
 * claim. Unique `(topic, idempotency_key)` makes a second stage with the same key a no-op. This module does not send
 * messages: the caller, such as Queue, sends them and records the result with `settle()`.
 *
 * `stage()` creates the table inside the transaction, so it does not wait for a second connection that waits for the
 * transaction, as on PGlite or a local SQLite file. On Postgres, an advisory lock lets one creator run at once.
 *
 * A topic `<namespace>:<name>` belongs to the owner of that namespace, such as Events. `claim()`, `list()`, `retry()`,
 * and `prune()` without `namespace` see only topics without one, so a sender never takes the messages of another owner.
 */
import { sql } from "drizzle-orm"

import { afterBatchCommit, afterCommit, openTransactionRoot, schemaDatabase, transactionDatabase } from "./after-commit.ts"
import { chunkParameters } from "./chunk-parameters.ts"
import { queryRows } from "./idempotency.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

import type { SQL } from "drizzle-orm"
import type { IdempotencyDatabase } from "./idempotency.ts"

/** A message to send after a commit. */
export interface OutboxMessage {
  /** What receives the message, such as the name of a Queue Definition. */
  topic: string
  /** JSON value. */
  payload: unknown
  /**
   * Two messages of one topic with the same key are one message: the second stage returns the first one's id. The
   * sender passes the key on, so the receiver can drop a message sent twice. Default: the id of the message.
   */
  idempotencyKey?: string
  /**
   * JSON options for the sender. `dedupeUntil`, a time in milliseconds since the epoch, keeps the key of a `sent`
   * message taken until then: `prune()` keeps the message, and a stage with the key after that time replaces it.
   */
  options?: Record<string, unknown>
}

/** One stored outbox message. Times are milliseconds since the epoch. */
export interface OutboxEntry {
  id: string
  topic: string
  idempotencyKey: string
  payload: unknown
  options?: Record<string, unknown>
  /** `pending` waits for a send, `sent` is done, and `failed` used all its attempts. */
  state: "failed" | "pending" | "sent"
  /** Send attempts so far. */
  attempts: number
  /** End of the current claim. Only that claim can settle the message. */
  claimedUntil?: number
  /** When a pending message may be sent again. */
  nextAttemptAt: number
  createdAt: number
  sentAt?: number
  lastError?: string
}

/** Selects the topics `<namespace>:<name>`. Without it, a call sees only topics that have no namespace. */
export interface OutboxNamespaceOption {
  /** The exact prefix before the first colon, such as `"events"`. */
  namespace?: string
}

export interface OutboxClaimOptions extends OutboxNamespaceOption {
  /** Takes this message only. */
  id?: string
  /** Default 50. */
  limit?: number
  /** Cutoff for retry times, when a sweep claims work one row at a time. Defaults to `now`. */
  dueBy?: number
  now?: number
}

export interface OutboxListFilter extends OutboxNamespaceOption {
  /** Lists this message only. */
  id?: string
  /** Lists the messages whose idempotency key is exactly this, or starts with this and a colon. Applies before `limit`. */
  keyFamily?: string
  /** Default 100. */
  limit?: number
  state?: OutboxEntry["state"]
  topic?: string
}

export interface OutboxPruneOptions extends OutboxNamespaceOption {
  /** Which messages to delete. `failed` deletes the messages created before `before`. Default `sent`. */
  state?: "failed" | "sent"
}

export interface OutboxSettleOptions {
  /** The error of a failed send. Without it, the message is `sent`. */
  error?: string
  /** After this many attempts, a failed message becomes `failed`. Default 10. */
  maxAttempts?: number
  now?: number
}

interface OutboxInsertOptions {
  id?: string
  requires?: string
  createdAt?: number
}

type OutboxStatementOptions =
  | (OutboxInsertOptions & { ifChanged?: never })
  | (Omit<OutboxInsertOptions, "requires"> & { requires?: never, ifChanged?: boolean })

/**
 * The outbox of one Database: messages saved in a transaction and sent after it commits. The Queue sends with
 * `send(payload, { transaction: tx })` use it on every driver that cannot join the transaction itself.
 */
export interface Outbox {
  /**
   * Saves `message` in the transaction of `tx` and runs `onCommit(id)` after it commits. When the topic already has a
   * message with the key, it saves nothing, runs nothing, and returns that message's id with `duplicate: true`.
   */
  stage: (tx: unknown, message: OutboxMessage, onCommit: (id: string) => unknown, insert?: OutboxInsertOptions) => Promise<{ duplicate: boolean, id: string }>
  /** Builds a batch statement and a provisional ID. A duplicate key keeps the existing row and discards this ID. */
  statement: (message: OutboxMessage, onCommit: (id: string) => unknown, insert?: OutboxStatementOptions) => Promise<{ id: string, statement: object }>
  /** Deletes group markers with no remaining deliveries. A delivery key is the marker ID, optionally with a suffix. */
  pruneGroups: (markerTopic: string, deliveryNamespace: string, candidateIds?: readonly string[]) => Promise<void>
  /**
   * Takes pending messages that are due for one sender and counts an attempt. A taken message stays with the sender for
   * five minutes: when its process dies, the next claim after that takes it again. With `id`, it takes that message only.
   */
  claim: (options?: OutboxClaimOptions) => Promise<OutboxEntry[]>
  /** Records the send if the claim still matches. Returns `undefined` if the claim was superseded. */
  settle: (entry: OutboxEntry, options?: OutboxSettleOptions) => Promise<OutboxEntry["state"] | undefined>
  /** Records a batch of sends in one database round trip when the driver supports `db.batch()`. */
  settleMany?: (items: ReadonlyArray<{ entry: OutboxEntry, options?: OutboxSettleOptions }>) => Promise<Array<OutboxEntry["state"] | undefined>>
  /** Messages, newest first. A read of an unused outbox returns no messages and leaves the schema unchanged. */
  list: (filter?: OutboxListFilter) => Promise<OutboxEntry[]>
  /** Makes a `failed` message pending again with new attempts. Returns `false` when no failed message has the id. */
  retry: (id: string, options?: OutboxNamespaceOption) => Promise<boolean>
  /**
   * Deletes `sent` messages sent before `before`, except those with a `dedupeUntil` that has not passed. With
   * `state: "failed"`, deletes `failed` messages created before `before`. Returns how many.
   */
  prune: (before: number, options?: OutboxPruneOptions) => Promise<number>
  /** Deletes expired `sent` and `failed` messages together, in one batch when the driver supports `db.batch()`. */
  pruneSweep?: (options: { namespace?: string, sentBefore: number, failedBefore: number, prunedKeys?: Set<string> }) => Promise<number>
}

export const outboxTable = "vitehub_outbox"
const table = sql.raw(outboxTable)
export const markerNamespace = "vitehub-event-keys"
export const markerTopic = `${markerNamespace}:key`
export const sourceNamespace = "vitehub-event-sources"
export const sourceTopic = `${sourceNamespace}:database`
export const claimLeaseMs = 300_000
const retryBaseMs = 30_000
const retryMaxMs = 3_600_000
export const defaultOutboxMaxAttempts = 10

const ready = new WeakSet<object>()

function isPostgres(db: IdempotencyDatabase): db is { execute(query: SQL): PromiseLike<unknown> } {
  return typeof db.execute === "function"
}

const noNamespaceSentinel = ":"

function namespaceExpression(postgres: boolean, topic = sql.raw("topic")): SQL {
  return postgres
    ? sql`(CASE WHEN position(':' IN ${topic}) > 0 THEN split_part(${topic}, ':', 1) ELSE ':' END)`
    : sql`(CASE WHEN instr(${topic}, ':') > 0 THEN substr(${topic}, 1, instr(${topic}, ':') - 1) ELSE ':' END)`
}

function createStatements(db: IdempotencyDatabase): SQL[] {
  const postgres = isPostgres(db)
  const time = postgres ? sql.raw("BIGINT") : sql.raw("INTEGER")
  const idempotencyKeyColumn = postgres ? sql.raw('idempotency_key COLLATE "C"') : sql.raw("idempotency_key")
  const nsExpr = namespaceExpression(postgres)
  return [
    sql`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, topic TEXT NOT NULL, idempotency_key TEXT NOT NULL, payload TEXT NOT NULL, options TEXT, state TEXT NOT NULL, attempts INTEGER NOT NULL, next_attempt_at ${time} NOT NULL, claimed_until ${time}, last_error TEXT, created_at ${time} NOT NULL, sent_at ${time})`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS vitehub_outbox_topic_key ON ${table} (topic, idempotency_key)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_outbox_due ON ${table} (state, next_attempt_at)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_outbox_created_at ON ${table} (state, created_at)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_outbox_state_sent_at ON ${table} (state, sent_at)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_outbox_topic_created ON ${table} (topic, created_at DESC, id DESC)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_outbox_idempotency_key ON ${table} (${idempotencyKeyColumn}, created_at DESC, id DESC)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_outbox_ns_created ON ${table} (${nsExpr}, created_at DESC, id DESC)`,
    sql`CREATE INDEX IF NOT EXISTS vitehub_outbox_ns_state_created ON ${table} (${nsExpr}, state, created_at DESC, id DESC)`,
  ]
}

async function createTable(db: IdempotencyDatabase): Promise<void> {
  const identity = schemaDatabase(db)
  if (ready.has(identity)) return
  const statements = createStatements(db)
  if (!isPostgres(db)) {
    const batch: unknown = Reflect.get(db, "batch")
    const run: unknown = Reflect.get(db, "run")
    if (typeof batch === "function" && typeof run === "function") {
      await Reflect.apply(batch, db, [statements.map(statement => Reflect.apply(run, db, [statement]))])
      ready.add(identity)
      return
    }
  }
  const run: unknown = Reflect.get(db, "run")
  const execute = isPostgres(db) ? db.execute : typeof run === "function" ? run : db.all
  for (const statement of statements) await Reflect.apply(execute, db, [statement])
  ready.add(identity)
}

async function createTableInTransaction(tx: IdempotencyDatabase, db: IdempotencyDatabase): Promise<void> {
  const identity = schemaDatabase(db)
  if (ready.has(identity)) return
  if (isPostgres(tx)) await queryRows(tx, sql`SELECT pg_advisory_xact_lock(hashtext(${outboxTable}))`)
  for (const statement of createStatements(tx)) await queryRows(tx, statement)
  afterCommit(tx, () => ready.add(identity))
}

function toNumber(value: unknown): number {
  return typeof value === "number" ? value : Number(value)
}

function toEntry(row: Record<string, unknown>): OutboxEntry {
  // SAFETY: `insertStatement()` writes `options` as the JSON of a `Record<string, unknown>`.
  const options = typeof row.options === "string" ? JSON.parse(row.options) as Record<string, unknown> : undefined
  return {
    attempts: toNumber(row.attempts),
    ...(row.claimed_until == null ? {} : { claimedUntil: toNumber(row.claimed_until) }),
    createdAt: toNumber(row.created_at),
    id: String(row.id),
    idempotencyKey: String(row.idempotency_key),
    ...(typeof row.last_error === "string" ? { lastError: row.last_error } : {}),
    nextAttemptAt: toNumber(row.next_attempt_at),
    ...(options ? { options } : {}),
    payload: JSON.parse(String(row.payload)),
    ...(row.sent_at === null || row.sent_at === undefined ? {} : { sentAt: toNumber(row.sent_at) }),
    state: row.state === "sent" || row.state === "failed" ? row.state : "pending",
    topic: String(row.topic),
  }
}

function insertStatement(id: string, message: OutboxMessage, now: number, requires?: string, ifChanged = false): SQL {
  const options = message.options === undefined ? null : JSON.stringify(message.options)
  const marker = message.topic === markerTopic || message.topic === sourceTopic
  const initialState = sql.raw(marker ? "'marker'" : "'pending'")
  const values = sql`${id}, ${message.topic}, ${message.idempotencyKey ?? id}, ${JSON.stringify(message.payload ?? null)}, ${options}, ${initialState}, 0, CAST(${now} AS BIGINT), CAST(${now} AS BIGINT)`
  const rows = ifChanged ? sql`SELECT ${values} WHERE changes() = 1`
    : requires === undefined ? sql`VALUES (${values})` : sql`SELECT ${values} WHERE EXISTS (SELECT 1 FROM ${table} WHERE id = ${requires})`
  return sql`INSERT INTO ${table} (id, topic, idempotency_key, payload, options, state, attempts, next_attempt_at, created_at)
    ${rows}
    ON CONFLICT (topic, idempotency_key) DO NOTHING`
}

const dedupeUntilKey = "dedupeUntil"

function dedupeDeadline(options: unknown): number | undefined {
  if (typeof options !== "string") return
  const parsed: unknown = JSON.parse(options)
  const until = parsed !== null && typeof parsed === "object" ? Reflect.get(parsed, dedupeUntilKey) : undefined
  if (typeof until === "number" && Number.isFinite(until)) return until
}

function topicInNamespace(topic: string, namespace: string | undefined): boolean {
  if (namespace === undefined) return !topic.includes(":")
  return !namespace.includes(":") && topic.startsWith(`${namespace}:`)
}

function inNamespace(namespace: string | undefined, postgres: boolean, topic = sql.raw("topic")): SQL {
  if (namespace === undefined) return sql`${namespaceExpression(postgres, topic)} = ${noNamespaceSentinel}`
  if (namespace.includes(":")) return sql`FALSE`
  return sql`${namespaceExpression(postgres, topic)} = ${namespace}`
}

function namespacePrefixRange(namespace: string, postgres: boolean, topic: SQL): SQL {
  if (namespace.includes(":")) return sql`FALSE`
  const prefix = `${namespace}:`
  const upper = `${namespace};`
  return postgres
    ? sql`(${topic} COLLATE "C" >= ${prefix} AND ${topic} COLLATE "C" < ${upper})`
    : sql`(${topic} >= ${prefix} AND ${topic} < ${upper})`
}

function addPrunedKeyCandidates(keys: Set<string>, idempotencyKey: string): void {
  keys.add(idempotencyKey)
  let colon = idempotencyKey.indexOf(":")
  while (colon !== -1) {
    keys.add(idempotencyKey.slice(0, colon))
    colon = idempotencyKey.indexOf(":", colon + 1)
  }
}

function backoff(attempts: number): number {
  return Math.min(retryBaseMs * 2 ** Math.max(0, attempts - 1), retryMaxMs)
}

function buildSettleStatement(
  entry: OutboxEntry,
  { error, maxAttempts = defaultOutboxMaxAttempts, now = Date.now() }: OutboxSettleOptions = {},
): { expectedState: OutboxEntry["state"], statement: SQL } | undefined {
  if (entry.claimedUntil === undefined) return
  const claim = sql`id = ${entry.id} AND claimed_until = ${entry.claimedUntil} AND attempts = ${entry.attempts} AND state = 'pending'`
  if (error === undefined) {
    return {
      expectedState: "sent",
      statement: sql`UPDATE ${table} SET state = 'sent', sent_at = ${now}, claimed_until = NULL, last_error = NULL WHERE ${claim} RETURNING id`,
    }
  }
  const state = entry.attempts >= maxAttempts ? "failed" : "pending"
  return {
    expectedState: state,
    statement: sql`UPDATE ${table} SET state = ${state}, last_error = ${error}, claimed_until = NULL, next_attempt_at = ${now + backoff(entry.attempts)} WHERE ${claim} RETURNING id`,
  }
}

function asDatabase(tx: unknown): IdempotencyDatabase {
  if (tx === null || typeof tx !== "object") throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_NO_TRANSACTION()
  const execute: unknown = Reflect.get(tx, "execute")
  const all: unknown = Reflect.get(tx, "all")
  if (typeof execute !== "function" && typeof all !== "function") throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_NO_TRANSACTION()
  // SAFETY: a Drizzle Postgres transaction has `execute()`, a Drizzle SQLite one has `all()`, as `queryRows()` reads them.
  return tx as IdempotencyDatabase
}

/** The outbox in the table `vitehub_outbox` of the Drizzle database `db`. The first write creates the table. */
export function createOutbox(db: IdempotencyDatabase): Outbox {
  async function query(statement: SQL): Promise<Record<string, unknown>[]> {
    try {
      return await queryRows(db, statement)
    }
    catch (error) {
      if (ready.has(schemaDatabase(db))) throw error
      await createTable(db).catch(() => { throw error })
      return await queryRows(db, statement)
    }
  }

  return {
    async stage(tx, message, onCommit, { id = crypto.randomUUID(), requires, createdAt = Date.now() }: OutboxInsertOptions = {}) {
      const root = openTransactionRoot(tx)
      if (root !== transactionDatabase(db)) throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_WRONG_DATABASE()
      const executor = asDatabase(tx)
      await createTableInTransaction(executor, db)
      const insert = async () => (await queryRows(executor, sql`${insertStatement(id, message, createdAt, requires)} RETURNING id`)).length > 0
      if (!await insert()) {
        const [existing] = await queryRows(executor, sql`SELECT id, options, state FROM ${table} WHERE topic = ${message.topic} AND idempotency_key = ${message.idempotencyKey ?? id}`)
        if (existing?.state !== "sent" || (dedupeDeadline(existing.options) ?? Infinity) > Date.now()) return { duplicate: true, id: existing ? String(existing.id) : id }
        await queryRows(executor, sql`DELETE FROM ${table} WHERE id = ${existing.id} AND state = 'sent' RETURNING id`)
        if (!await insert()) {
          const [winner] = await queryRows(executor, sql`SELECT id FROM ${table} WHERE topic = ${message.topic} AND idempotency_key = ${message.idempotencyKey ?? id}`)
          return { duplicate: true, id: String(winner?.id) }
        }
      }
      afterCommit(tx, () => onCommit(id))
      return { duplicate: false, id }
    },
    async statement(message, onCommit, { id = crypto.randomUUID(), requires, ifChanged, createdAt = Date.now() }: OutboxStatementOptions = {}) {
      if (ifChanged && isPostgres(db)) throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_NO_TRANSACTION()
      await createTable(db)
      const run: unknown = Reflect.get(db, isPostgres(db) ? "execute" : "run")
      if (typeof run !== "function") throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_NO_TRANSACTION()
      const statement: unknown = Reflect.apply(run, db, [insertStatement(id, message, createdAt, requires, ifChanged)])
      if (statement === null || typeof statement !== "object") throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_NO_TRANSACTION()
      return { id, statement: afterBatchCommit(statement, () => onCommit(id)) }
    },
    async pruneGroups(markerTopic, deliveryNamespace, candidateIds) {
      if (candidateIds !== undefined && candidateIds.length === 0) return
      const postgres = isPostgres(db)
      const deliveryRange = namespacePrefixRange(deliveryNamespace, postgres, postgres ? sql.raw("delivery.topic") : sql.raw("+delivery.topic"))
      const exactKey = postgres
        ? sql`delivery.idempotency_key COLLATE "C" = marker.id`
        : sql`delivery.idempotency_key = marker.id`
      const prefixKey = postgres
        ? sql`(delivery.idempotency_key COLLATE "C" >= marker.id || ':' AND delivery.idempotency_key COLLATE "C" < marker.id || ';')`
        : sql`(delivery.idempotency_key >= marker.id || ':' AND delivery.idempotency_key < marker.id || ';')`
      const unusedIndexed = sql`NOT EXISTS (SELECT 1 FROM ${table} AS delivery WHERE ${exactKey} AND ${deliveryRange})
        AND NOT EXISTS (SELECT 1 FROM ${table} AS delivery WHERE ${prefixKey} AND ${deliveryRange})`
      const markerTopicColumn = postgres ? sql.raw("marker.topic") : sql.raw("+marker.topic")
      const pruneCandidates = async (ids: readonly string[]) => {
        for (const chunk of chunkParameters(ids, { limit: postgres ? 1000 : 90 })) {
          const placeholders = sql.join(chunk.map(id => sql`${id}`), sql`, `)
          await query(sql`DELETE FROM ${table} AS marker WHERE ${markerTopicColumn} = ${markerTopic} AND marker.id IN (${placeholders}) AND ${unusedIndexed} RETURNING id`)
        }
      }
      if (candidateIds !== undefined) {
        await pruneCandidates(candidateIds)
        return
      }
      const deliveries = namespacePrefixRange(deliveryNamespace, postgres, sql.raw("delivery.topic"))
      const colons = postgres ? sql`position(':' IN marker.id)` : sql`instr(marker.id, ':')`
      const group = postgres
        ? sql`split_part(delivery.idempotency_key, ':', 1)`
        : sql`CASE WHEN instr(delivery.idempotency_key, ':') > 0 THEN substr(delivery.idempotency_key, 1, instr(delivery.idempotency_key, ':') - 1) ELSE delivery.idempotency_key END`
      const unusedSimple = postgres
        ? sql`NOT EXISTS (SELECT 1 FROM ${table} AS delivery WHERE ${deliveries} AND ${group} = marker.id)`
        : sql`marker.id NOT IN (SELECT ${group} FROM ${table} AS delivery WHERE ${deliveries})`
      await query(sql`DELETE FROM ${table} AS marker WHERE marker.topic = ${markerTopic} AND ${colons} = 0 AND ${unusedSimple} RETURNING id`)
      const colonRows = await query(sql`SELECT id FROM ${table} WHERE topic = ${markerTopic} AND ${postgres ? sql`position(':' IN id)` : sql`instr(id, ':')`} > 0`)
      if (colonRows.length > 0) await pruneCandidates(colonRows.map(row => String(row.id)))
    },
    async claim({ id, limit = 50, namespace, now = Date.now(), dueBy = now }: OutboxClaimOptions = {}) {
      const postgres = isPostgres(db)
      const free = sql`state = 'pending' AND (claimed_until IS NULL OR claimed_until <= ${now}) AND ${inNamespace(namespace, postgres, !postgres && id === undefined ? sql.raw("+topic") : undefined)}`
      const pick = id === undefined
        ? sql`SELECT id FROM ${table} WHERE ${free} AND next_attempt_at <= ${dueBy} ORDER BY created_at, id LIMIT ${limit}`
        : sql`SELECT id FROM ${table} WHERE ${free} AND id = ${id}`
      const rows = await query(sql`UPDATE ${table} SET claimed_until = ${now + claimLeaseMs}, attempts = attempts + 1
        WHERE id IN (${pick}) AND ${free} RETURNING *`)
      return rows.map(toEntry).sort((first, second) => first.createdAt - second.createdAt || (first.id < second.id ? -1 : first.id > second.id ? 1 : 0))
    },
    async settle(entry, { error, maxAttempts = defaultOutboxMaxAttempts, now = Date.now() }: OutboxSettleOptions = {}) {
      const built = buildSettleStatement(entry, { error, maxAttempts, now })
      if (!built) return
      const rows = await query(built.statement)
      return rows.length ? built.expectedState : undefined
    },
    async settleMany(items) {
      if (!items.length) return []
      const results: Array<OutboxEntry["state"] | undefined> = Array.from({ length: items.length }, () => undefined)
      const built = items.flatMap((item, index) => {
        const prepared = buildSettleStatement(item.entry, item.options)
        return prepared ? [{ ...prepared, index }] : []
      })
      if (!built.length) return results
      if (!isPostgres(db)) {
        const batch: unknown = Reflect.get(db, "batch")
        if (typeof batch === "function") {
          for (let start = 0; start < built.length; start += 50) {
            const slice = built.slice(start, start + 50)
            const batchResults: unknown = await Reflect.apply(batch, db, [slice.map(item => db.all(item.statement))])
            if (Array.isArray(batchResults)) {
              for (let offset = 0; offset < slice.length; offset++) {
                const rows: unknown = batchResults[offset]
                if (Array.isArray(rows) && rows.length > 0) results[slice[offset]!.index] = slice[offset]!.expectedState
              }
            }
          }
          return results
        }
      }
      await Promise.all(built.map(async (item) => {
        const rows = await query(item.statement)
        if (rows.length > 0) results[item.index] = item.expectedState
      }))
      return results
    },
    async list({ id, keyFamily, limit = 100, namespace, state, topic }: OutboxListFilter = {}) {
      const postgres = isPostgres(db)
      if (!ready.has(schemaDatabase(db))) {
        const exists = postgres
          ? sql`SELECT 1 WHERE to_regclass(${outboxTable}) IS NOT NULL`
          : sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${outboxTable}`
        if (!(await queryRows(db, exists)).length) return []
      }
      const topicFilters = topic
        ? (topicInNamespace(topic, namespace) ? [sql`topic = ${topic}`] : [sql`FALSE`])
        : [inNamespace(namespace, postgres, !postgres && keyFamily !== undefined ? sql.raw("+topic") : undefined)]
      const baseFilters = [
        ...topicFilters,
        ...(id === undefined ? [] : [sql`id = ${id}`]),
        ...(state === "pending" ? [sql`state IN ('pending', 'marker')`] : state ? [sql`state = ${state}`] : []),
      ]
      if (keyFamily !== undefined) {
        const family = `${keyFamily}:`
        const familyUpper = `${keyFamily};`
        const exactKey = postgres ? sql`idempotency_key COLLATE "C" = ${keyFamily}` : sql`idempotency_key = ${keyFamily}`
        const prefixKey = postgres
          ? sql`(idempotency_key COLLATE "C" >= ${family} AND idempotency_key COLLATE "C" < ${familyUpper})`
          : sql`(idempotency_key >= ${family} AND idempotency_key < ${familyUpper})`
        const exactWhere = sql.join([...baseFilters, exactKey], sql` AND `)
        const prefixWhere = sql.join([...baseFilters, prefixKey], sql` AND `)
        return (await queryRows(db, sql`SELECT * FROM (SELECT * FROM ${table} WHERE ${exactWhere} UNION ALL SELECT * FROM ${table} WHERE ${prefixWhere}) AS outbox_family ORDER BY created_at DESC, id DESC LIMIT ${limit}`)).map(toEntry)
      }
      if (state === "pending" && id === undefined && topic === undefined && keyFamily === undefined) {
        const ns = topicFilters[0]!
        return (await queryRows(db, sql`SELECT * FROM (
          SELECT * FROM (SELECT * FROM ${table} WHERE ${ns} AND state = 'pending' ORDER BY created_at DESC, id DESC LIMIT ${limit}) AS outbox_pending_rows
          UNION ALL
          SELECT * FROM (SELECT * FROM ${table} WHERE ${ns} AND state = 'marker' ORDER BY created_at DESC, id DESC LIMIT ${limit}) AS outbox_marker_rows
        ) AS outbox_pending ORDER BY created_at DESC, id DESC LIMIT ${limit}`)).map(toEntry)
      }
      return (await queryRows(db, sql`SELECT * FROM ${table} WHERE ${sql.join(baseFilters, sql` AND `)} ORDER BY created_at DESC, id DESC LIMIT ${limit}`)).map(toEntry)
    },
    async retry(id, { namespace }: OutboxNamespaceOption = {}) {
      const rows = await query(sql`UPDATE ${table} SET state = 'pending', attempts = 0, next_attempt_at = ${Date.now()}, claimed_until = NULL, last_error = NULL
        WHERE id = ${id} AND state = 'failed' AND ${inNamespace(namespace, isPostgres(db))} RETURNING id`)
      return rows.length > 0
    },
    async prune(before, { namespace, state = "sent" }: OutboxPruneOptions = {}) {
      const postgres = isPostgres(db)
      if (state === "failed") return (await query(sql`DELETE FROM ${table} WHERE state = 'failed' AND created_at < ${before} AND ${inNamespace(namespace, postgres)} RETURNING id`)).length
      const ns = inNamespace(namespace, postgres, !postgres ? sql.raw("+topic") : undefined)
      const holds = sql.raw(`options LIKE '%"${dedupeUntilKey}"%'`)
      const sentBefore = sql`state = 'sent' AND sent_at < ${before} AND ${ns}`
      const deletePlain = sql`DELETE FROM ${table} WHERE ${sentBefore} AND (options IS NULL OR NOT ${holds}) RETURNING id`
      const selectHeld = sql`SELECT id, options FROM ${table} WHERE ${sentBefore} AND ${holds}`
      let plain: Record<string, unknown>[]
      let held: Record<string, unknown>[]
      const batch: unknown = !postgres && ready.has(schemaDatabase(db)) ? Reflect.get(db, "batch") : undefined
      if (typeof batch === "function" && !postgres) {
        const batched: unknown = await Reflect.apply(batch, db, [[db.all(deletePlain), db.all(selectHeld)]])
        // SAFETY: `db.batch([db.all(...), db.all(...)])` resolves to one row array per statement.
        const [plainRows, heldRows] = batched as [Record<string, unknown>[], Record<string, unknown>[]]
        plain = plainRows
        held = heldRows
      }
      else {
        plain = await query(deletePlain)
        held = await query(selectHeld)
      }
      const now = Date.now()
      const expiredIds: string[] = []
      for (const row of held) {
        if ((dedupeDeadline(row.options) ?? -Infinity) > now) continue
        expiredIds.push(String(row.id))
      }
      let pruned = plain.length
      for (const chunk of chunkParameters(expiredIds, { limit: isPostgres(db) ? 1000 : 100 })) {
        const placeholders = sql.join(chunk.map(id => sql`${id}`), sql`, `)
        pruned += (await query(sql`DELETE FROM ${table} WHERE id IN (${placeholders}) AND state = 'sent' RETURNING id`)).length
      }
      return pruned
    },
    async pruneSweep({ namespace, sentBefore, failedBefore, prunedKeys }) {
      const postgres = isPostgres(db)
      const sentNs = inNamespace(namespace, postgres, !postgres ? sql.raw("+topic") : undefined)
      const failedNs = inNamespace(namespace, postgres)
      const holds = sql.raw(`options LIKE '%"${dedupeUntilKey}"%'`)
      const sentFilter = sql`state = 'sent' AND sent_at < ${sentBefore} AND ${sentNs}`
      const deletePlain = sql`DELETE FROM ${table} WHERE ${sentFilter} AND (options IS NULL OR NOT ${holds}) RETURNING idempotency_key`
      const selectHeld = sql`SELECT id, options FROM ${table} WHERE ${sentFilter} AND ${holds}`
      const deleteFailed = sql`DELETE FROM ${table} WHERE state = 'failed' AND created_at < ${failedBefore} AND ${failedNs} RETURNING idempotency_key`
      let plain: Record<string, unknown>[]
      let held: Record<string, unknown>[]
      let failed: Record<string, unknown>[]
      const batch: unknown = !postgres && ready.has(schemaDatabase(db)) ? Reflect.get(db, "batch") : undefined
      if (typeof batch === "function" && !postgres) {
        const batched: unknown = await Reflect.apply(batch, db, [[db.all(deletePlain), db.all(selectHeld), db.all(deleteFailed)]])
        // SAFETY: `db.batch([db.all(...), db.all(...), db.all(...)])` resolves to one row array per statement.
        const [plainRows, heldRows, failedRows] = batched as [Record<string, unknown>[], Record<string, unknown>[], Record<string, unknown>[]]
        plain = plainRows
        held = heldRows
        failed = failedRows
      }
      else {
        plain = await query(deletePlain)
        held = await query(selectHeld)
        failed = await query(deleteFailed)
      }
      const now = Date.now()
      const expiredIds: string[] = []
      for (const row of held) {
        if ((dedupeDeadline(row.options) ?? -Infinity) > now) continue
        expiredIds.push(String(row.id))
      }
      if (prunedKeys) {
        for (const row of plain) addPrunedKeyCandidates(prunedKeys, String(row.idempotency_key))
        for (const row of failed) addPrunedKeyCandidates(prunedKeys, String(row.idempotency_key))
      }
      let pruned = plain.length + failed.length
      for (const chunk of chunkParameters(expiredIds, { limit: isPostgres(db) ? 1000 : 100 })) {
        const placeholders = sql.join(chunk.map(id => sql`${id}`), sql`, `)
        const deleted = await query(sql`DELETE FROM ${table} WHERE id IN (${placeholders}) AND state = 'sent' RETURNING idempotency_key`)
        pruned += deleted.length
        if (prunedKeys) {
          for (const row of deleted) addPrunedKeyCandidates(prunedKeys, String(row.idempotency_key))
        }
      }
      return pruned
    },
  }
}
