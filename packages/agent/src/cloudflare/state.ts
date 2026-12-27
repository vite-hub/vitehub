import type { AgentStateCacheMutation } from "../internal/state-lock.ts"
import { DurableObject } from "cloudflare:workers"

import { parseAgentStateQueueEntry } from "../internal/state-queue.ts"

import type { Lock } from "chat"

interface CloudflareSqlCursor {
  one(): Record<string, unknown>
  toArray(): Array<Record<string, unknown>>
}

interface CloudflareSqlStorage {
  exec(query: string, ...bindings: unknown[]): CloudflareSqlCursor
}

interface CloudflareDurableObjectStorage {
  setAlarm(timestamp: number): Promise<void>
  sql: CloudflareSqlStorage
  transactionSync<T>(callback: () => T): T
}

interface CloudflareDurableObjectState {
  blockConcurrencyWhile(callback: () => Promise<void>): void
  storage: CloudflareDurableObjectStorage
}

export class ViteHubAgentStateDO<TEnv = unknown> extends DurableObject<TEnv> {
  declare protected ctx: CloudflareDurableObjectState
  private readonly sql: CloudflareSqlStorage
  private scheduledAlarmAt: number | null = null

  constructor(ctx: CloudflareDurableObjectState, env: TEnv) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    ctx.blockConcurrencyWhile(async () => {
      this.migrate()
    })
  }

  acquireLock(threadId: string, ttlMs: number): Lock | null {
    return this.acquireLockWith(threadId, ttlMs, [], []).lock
  }

  /**
   * Takes the lock and, only when it gets it, applies `mutations` and reads `keys`, in one request and one transaction.
   * When the lock is already held and `onContentionMutations` is provided, applies those mutations in the same transaction.
   */
  acquireLockWith(
    threadId: string,
    ttlMs: number,
    mutations: readonly AgentStateCacheMutation[],
    keys: readonly string[],
    onContentionMutations?: readonly AgentStateCacheMutation[],
  ): { contentionApplied?: boolean, lock: Lock | null, values: Array<string | null> } {
    const result = this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      this.sql.exec("DELETE FROM locks WHERE thread_id = ? AND expires_at <= ?", threadId, now)
      const existing = this.sql.exec("SELECT 1 FROM locks WHERE thread_id = ? LIMIT 1", threadId).toArray()
      if (existing.length > 0) {
        const contentionApplied = Boolean(onContentionMutations?.length)
        const earliestExpiresAt = contentionApplied ? this.applyCacheMutations(onContentionMutations!) : null
        return { contentionApplied, earliestExpiresAt, lock: null, values: [] }
      }

      const token = crypto.randomUUID()
      const expiresAt = now + ttlMs
      this.sql.exec("INSERT INTO locks (thread_id, token, expires_at) VALUES (?, ?, ?)", threadId, token, expiresAt)
      const mutationExpiry = this.applyCacheMutations(mutations)
      const earliestExpiresAt = mutationExpiry !== null && mutationExpiry < expiresAt ? mutationExpiry : expiresAt
      return { contentionApplied: false, earliestExpiresAt, lock: { expiresAt, threadId, token }, values: this.cacheGetMany(keys) }
    })
    if (result.earliestExpiresAt !== null) this.scheduleCleanupIfNeeded(result.earliestExpiresAt)
    return {
      ...(result.contentionApplied ? { contentionApplied: true } : {}),
      lock: result.lock,
      values: result.values,
    }
  }

  alarm(): Promise<void> {
    return this.cleanupExpiredState()
  }

  cacheMutateWithLock(threadId: string, token: string, mutations: readonly AgentStateCacheMutation[]): boolean {
    const result = this.ctx.storage.transactionSync(() => {
      if (!this.holdsLock(threadId, token)) return { committed: false, earliestExpiresAt: null }
      return { committed: true, earliestExpiresAt: this.applyCacheMutations(mutations) }
    })
    if (result.committed && result.earliestExpiresAt !== null) this.scheduleCleanupIfNeeded(result.earliestExpiresAt)
    return result.committed
  }

  /** Applies `mutations` while the lease is live, releases the lock, then reads `keys`, in one request and one transaction. */
  releaseLockWith(threadId: string, token: string, mutations: readonly AgentStateCacheMutation[], keys: readonly string[]): { committed: boolean, values: Array<string | null> } {
    const result = this.ctx.storage.transactionSync(() => {
      const committed = this.holdsLock(threadId, token)
      const earliestExpiresAt = committed ? this.applyCacheMutations(mutations) : null
      this.releaseLock(threadId, token)
      return { committed, earliestExpiresAt, values: this.cacheGetMany(keys) }
    })
    if (result.committed && result.earliestExpiresAt !== null) this.scheduleCleanupIfNeeded(result.earliestExpiresAt)
    return { committed: result.committed, values: result.values }
  }

  private holdsLock(threadId: string, token: string): boolean {
    return this.sql.exec("SELECT 1 FROM locks WHERE thread_id = ? AND token = ? AND expires_at > ?", threadId, token, Date.now()).toArray().length > 0
  }

  private applyCacheMutations(mutations: readonly AgentStateCacheMutation[]): number | null {
    let earliestExpiresAt: number | null = null
    for (const mutation of mutations) {
      if (mutation.type === "delete") {
        this.sql.exec("DELETE FROM cache WHERE key = ?", mutation.key)
      }
      else {
        const expiresAt = mutation.ttlMs ? Date.now() + mutation.ttlMs : null
        this.sql.exec("INSERT OR REPLACE INTO cache (key, value, expires_at) VALUES (?, ?, ?)", mutation.key, JSON.stringify(mutation.value), expiresAt)
        if (expiresAt !== null && (earliestExpiresAt === null || expiresAt < earliestExpiresAt)) earliestExpiresAt = expiresAt
      }
    }
    return earliestExpiresAt
  }

  cacheDelete(key: string): void {
    this.sql.exec("DELETE FROM cache WHERE key = ?", key)
    this.sql.exec("DELETE FROM lists WHERE key = ?", key)
  }

  cacheGet(key: string): string | null {
    const rows = this.sql.exec("SELECT value FROM cache WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)", key, Date.now()).toArray()
    return typeof rows[0]?.value === "string" ? rows[0].value : null
  }

  private static readonly cacheGetChunkSize = 90

  cacheGetMany(keys: readonly string[]): Array<string | null> {
    if (!keys.length) return []
    const now = Date.now()
    const unique = [...new Set(keys)]
    const values = new Map<string, string>()
    for (let start = 0; start < unique.length; start += ViteHubAgentStateDO.cacheGetChunkSize) {
      const chunk = unique.slice(start, start + ViteHubAgentStateDO.cacheGetChunkSize)
      const placeholders = chunk.map(() => "?").join(", ")
      const rows = this.sql
        .exec(`SELECT key, value FROM cache WHERE key IN (${placeholders}) AND (expires_at IS NULL OR expires_at > ?)`, ...chunk, now)
        .toArray()
      for (const row of rows) {
        if (typeof row.key === "string" && typeof row.value === "string") values.set(row.key, row.value)
      }
    }
    return keys.map(key => values.get(key) ?? null)
  }

  cacheSet(key: string, value: string, ttlMs?: number): void {
    const expiresAt = ttlMs ? Date.now() + ttlMs : null
    this.sql.exec("INSERT OR REPLACE INTO cache (key, value, expires_at) VALUES (?, ?, ?)", key, value, expiresAt)
    if (expiresAt !== null) this.scheduleCleanupIfNeeded(expiresAt)
  }

  cacheSetIfNotExists(key: string, value: string, ttlMs?: number): boolean {
    const now = Date.now()
    const result = this.ctx.storage.transactionSync(() => {
      const existing = this.sql.exec("SELECT 1 FROM cache WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)", key, now).toArray()
      if (existing.length > 0) return { expiresAt: null, inserted: false }

      this.sql.exec("DELETE FROM cache WHERE key = ? AND expires_at IS NOT NULL AND expires_at <= ?", key, now)
      const expiresAt = ttlMs ? Date.now() + ttlMs : null
      this.sql.exec("INSERT INTO cache (key, value, expires_at) VALUES (?, ?, ?)", key, value, expiresAt)
      return { expiresAt, inserted: true }
    })
    if (result.inserted && result.expiresAt !== null) this.scheduleCleanupIfNeeded(result.expiresAt)
    return result.inserted
  }

  dequeue(threadId: string): string | null {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      this.sql.exec("DELETE FROM queue WHERE thread_id = ? AND expires_at <= ?", threadId, now)
      const rows = this.sql.exec("SELECT id, value FROM queue WHERE thread_id = ? ORDER BY id ASC LIMIT 1", threadId).toArray()
      const row = rows[0]
      if (!row) return null
      this.sql.exec("DELETE FROM queue WHERE id = ?", row.id)
      return typeof row.value === "string" ? row.value : null
    })
  }

  enqueue(threadId: string, value: string, maxSize: number): number {
    const entry = parseAgentStateQueueEntry(value)
    const result = this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM queue WHERE thread_id = ? AND expires_at <= ?", threadId, Date.now())
      this.sql.exec("INSERT INTO queue (thread_id, value, enqueued_at, expires_at) VALUES (?, ?, ?, ?)", threadId, value, entry.enqueuedAt, entry.expiresAt)
      this.sql.exec(
        `DELETE FROM queue WHERE thread_id = ? AND id NOT IN (
          SELECT id FROM queue WHERE thread_id = ? ORDER BY id DESC LIMIT ?
        )`,
        threadId,
        threadId,
        maxSize,
      )
      return Number(this.sql.exec("SELECT COUNT(*) as cnt FROM queue WHERE thread_id = ?", threadId).one().cnt)
    })
    this.scheduleCleanupIfNeeded(entry.expiresAt)
    return result
  }

  queuePeek(threadId: string): string | null {
    return this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM queue WHERE thread_id = ? AND expires_at <= ?", threadId, Date.now())
      const row = this.sql.exec("SELECT value FROM queue WHERE thread_id = ? ORDER BY id ASC LIMIT 1", threadId).toArray()[0]
      return typeof row?.value === "string" ? row.value : null
    })
  }

  queueReplaceHead(threadId: string, expected: string | null, replacement: string[], maxSize: number): boolean {
    const result = this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM queue WHERE thread_id = ? AND expires_at <= ?", threadId, Date.now())
      const queue = this.sql.exec("SELECT value FROM queue WHERE thread_id = ? ORDER BY id ASC", threadId).toArray()
      const current = typeof queue[0]?.value === "string" ? queue[0].value : null
      if (current !== expected) return { earliestExpiresAt: null, replaced: false }
      const retained = queue.slice(expected === null ? 0 : 1).flatMap((row) => (typeof row.value === "string" ? [row.value] : []))
      const next = maxSize > 0 ? [...replacement, ...retained].slice(-maxSize) : [...replacement, ...retained]
      this.sql.exec("DELETE FROM queue WHERE thread_id = ?", threadId)
      let earliestExpiresAt: number | null = null
      for (const value of next) {
        const entry = parseAgentStateQueueEntry(value)
        this.sql.exec("INSERT INTO queue (thread_id, value, enqueued_at, expires_at) VALUES (?, ?, ?, ?)", threadId, value, entry.enqueuedAt, entry.expiresAt)
        if (earliestExpiresAt === null || entry.expiresAt < earliestExpiresAt) earliestExpiresAt = entry.expiresAt
      }
      return { earliestExpiresAt, replaced: true }
    })
    if (result.replaced && result.earliestExpiresAt !== null) this.scheduleCleanupIfNeeded(result.earliestExpiresAt)
    return result.replaced
  }

  extendLock(threadId: string, token: string, ttlMs: number): boolean {
    const result = this.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const expiresAt = now + ttlMs
      const rows = this.sql
        .exec(
          `UPDATE locks SET expires_at = ?
          WHERE thread_id = ? AND token = ? AND expires_at > ?
          RETURNING thread_id`,
          expiresAt,
          threadId,
          token,
          now,
        )
        .toArray()
      return { expiresAt, updated: rows.length > 0 }
    })
    if (result.updated) this.scheduleCleanupIfNeeded(result.expiresAt)
    return result.updated
  }

  forceReleaseLock(threadId: string): void {
    this.sql.exec("DELETE FROM locks WHERE thread_id = ?", threadId)
  }

  isSubscribed(threadId: string): boolean {
    return this.sql.exec("SELECT 1 FROM subscriptions WHERE thread_id = ? LIMIT 1", threadId).toArray().length > 0
  }

  listAppend(key: string, value: string, maxLength?: number, ttlMs?: number): void {
    const now = Date.now()
    const expiresAt = ttlMs ? now + ttlMs : null
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "DELETE FROM lists WHERE key = ? AND (SELECT expires_at FROM lists WHERE key = ? ORDER BY id DESC LIMIT 1) <= ?",
        key,
        key,
        now,
      )
      this.sql.exec("INSERT INTO lists (key, value, expires_at) VALUES (?, ?, ?)", key, value, expiresAt)
      if (maxLength != null && maxLength > 0) {
        this.sql.exec(
          `DELETE FROM lists WHERE key = ? AND id < (
            SELECT id FROM lists WHERE key = ? ORDER BY id DESC LIMIT 1 OFFSET ?
          )`,
          key,
          key,
          maxLength - 1,
        )
      }
    })
    if (expiresAt !== null) this.scheduleCleanupIfNeeded(expiresAt)
  }

  listGet(key: string): string[] {
    const now = Date.now()
    this.sql.exec(
      "DELETE FROM lists WHERE key = ? AND (SELECT expires_at FROM lists WHERE key = ? ORDER BY id DESC LIMIT 1) <= ?",
      key,
      key,
      now,
    )
    return this.sql
      .exec("SELECT value FROM lists WHERE key = ? ORDER BY id ASC", key)
      .toArray()
      .map((row: { value?: unknown }) => (typeof row.value === "string" ? row.value : JSON.stringify(row.value)))
  }

  listGetMany(keys: readonly string[]): string[][] {
    if (!keys.length) return []
    const now = Date.now()
    const unique = [...new Set(keys)]
    const lists = new Map<string, string[]>()
    for (let start = 0; start < unique.length; start += ViteHubAgentStateDO.cacheGetChunkSize) {
      const chunk = unique.slice(start, start + ViteHubAgentStateDO.cacheGetChunkSize)
      const placeholders = chunk.map(() => "?").join(", ")
      const rows = this.sql
        .exec(
          `WITH matched AS (
            SELECT id, key, value, expires_at FROM lists WHERE key IN (${placeholders})
          )
          SELECT m.key, m.value
          FROM matched AS m
          JOIN (SELECT key, MAX(id) AS max_id FROM matched GROUP BY key) AS latest ON latest.key = m.key
          JOIN matched AS tail ON tail.id = latest.max_id
          WHERE tail.expires_at IS NULL OR tail.expires_at > ?
          ORDER BY m.id ASC`,
          ...chunk,
          now,
        )
        .toArray()
      for (const row of rows) {
        if (typeof row.key !== "string") continue
        const serialized = typeof row.value === "string" ? row.value : JSON.stringify(row.value)
        const list = lists.get(row.key)
        if (list) list.push(serialized)
        else lists.set(row.key, [serialized])
      }
    }
    return keys.map(key => [...(lists.get(key) ?? [])])
  }

  queueDepth(threadId: string): number {
    return Number(this.sql.exec("SELECT COUNT(*) as cnt FROM queue WHERE thread_id = ? AND expires_at > ?", threadId, Date.now()).one().cnt)
  }

  releaseLock(threadId: string, token: string): void {
    this.sql.exec("DELETE FROM locks WHERE thread_id = ? AND token = ?", threadId, token)
  }

  subscribe(threadId: string): void {
    this.sql.exec("INSERT OR IGNORE INTO subscriptions (thread_id) VALUES (?)", threadId)
  }

  unsubscribe(threadId: string): void {
    this.sql.exec("DELETE FROM subscriptions WHERE thread_id = ?", threadId)
  }

  private async cleanupExpiredState(): Promise<void> {
    this.scheduledAlarmAt = null
    try {
      const now = Date.now()
      this.sql.exec("DELETE FROM locks WHERE expires_at <= ?", now)
      this.sql.exec("DELETE FROM cache WHERE expires_at IS NOT NULL AND expires_at <= ?", now)
      this.sql.exec("DELETE FROM queue WHERE expires_at <= ?", now)
      this.sql.exec(
        `DELETE FROM lists WHERE key IN (
          SELECT expired.key FROM lists AS expired
          WHERE expired.expires_at IS NOT NULL AND expired.expires_at <= ?
            AND expired.id = (SELECT MAX(id) FROM lists WHERE key = expired.key)
        )`,
        now,
      )
      const next = this.nextExpiry()
      if (next !== null) {
        this.scheduledAlarmAt = next
        await this.ctx.storage.setAlarm(next)
      }
    } catch {
      const retryAt = Date.now() + 30_000
      this.scheduledAlarmAt = retryAt
      await this.ctx.storage.setAlarm(retryAt)
    }
  }

  private migrate(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS _schema_version (
        version INTEGER PRIMARY KEY
      );
    `)
    const row = this.sql.exec("SELECT COALESCE(MAX(version), 0) as version FROM _schema_version").one()
    if (Number(row.version || 0) !== 0) return
    this.sql.exec(`
      CREATE TABLE subscriptions (
        thread_id TEXT PRIMARY KEY
      );

      CREATE TABLE locks (
        thread_id TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE cache (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at INTEGER
      );

      CREATE INDEX idx_locks_expires ON locks(expires_at);
      CREATE INDEX idx_cache_expires ON cache(expires_at)
        WHERE expires_at IS NOT NULL;

      CREATE TABLE queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL,
        value TEXT NOT NULL,
        enqueued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX idx_queue_thread ON queue(thread_id, id);
      CREATE INDEX idx_queue_expires ON queue(expires_at);

      CREATE TABLE lists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        expires_at INTEGER
      );

      CREATE INDEX idx_lists_key ON lists(key, id);
      CREATE INDEX idx_lists_expires ON lists(expires_at)
        WHERE expires_at IS NOT NULL;

      INSERT INTO _schema_version (version) VALUES (2);
    `)
  }

  private nextExpiry(): number | null {
    const now = Date.now()
    const row = this.sql
      .exec(
        `SELECT MIN(expires_at) as next_expiry FROM (
        SELECT MIN(expires_at) AS expires_at FROM locks WHERE expires_at > ?
        UNION ALL
        SELECT MIN(expires_at) AS expires_at FROM cache WHERE expires_at IS NOT NULL AND expires_at > ?
        UNION ALL
        SELECT MIN(expires_at) AS expires_at FROM queue WHERE expires_at > ?
        UNION ALL
        SELECT MIN(expires_at) AS expires_at FROM lists WHERE expires_at IS NOT NULL AND expires_at > ?
      )`,
        now,
        now,
        now,
        now,
      )
      .one()
    return typeof row.next_expiry === "number" ? row.next_expiry : null
  }

  private scheduleCleanupIfNeeded(expiresAt?: number): void {
    const now = Date.now()
    if (expiresAt !== undefined && this.scheduledAlarmAt !== null && this.scheduledAlarmAt > now) {
      if (expiresAt >= this.scheduledAlarmAt) return
      this.setCleanupAlarm(expiresAt)
      return
    }
    const next = this.nextExpiry()
    if (next === null) return
    if (this.scheduledAlarmAt !== null && this.scheduledAlarmAt > now && this.scheduledAlarmAt <= next) return
    this.setCleanupAlarm(next)
  }

  private setCleanupAlarm(timestamp: number): void {
    this.scheduledAlarmAt = timestamp
    this.ctx.storage.setAlarm(timestamp).catch(() => {
      if (this.scheduledAlarmAt === timestamp) this.scheduledAlarmAt = null
    })
  }
}
