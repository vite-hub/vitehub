import { DurableObject } from "cloudflare:workers"

import { createRateLimitCounter } from "../internal/durable-object-counter.ts"

import type { RateLimitDriverPeekResult, RateLimitDriverResult } from "../types.ts"
import type { RateLimitCounter, RateLimitCounterWindow } from "../internal/durable-object-counter.ts"

type SqlValue = number | string | null

interface CounterState {
  storage: {
    setAlarm: (time: number) => Promise<void>
    sql: { exec: (query: string, ...bindings: SqlValue[]) => { toArray: () => Record<string, SqlValue>[] } }
  }
}

const columns = "window_ms, id, rate_limit, admitted, rejected, reset_at"

/**
 * Counts the fixed windows of one Rate Limit key. The Rate Limit build exports it from the Worker and binds it as
 * `VITEHUB_RATE_LIMIT`, with one instance for each Rate Limit name and key. It keeps its windows in SQLite, and an alarm
 * deletes the rows of the windows that ended.
 */
export class ViteHubRateLimit extends DurableObject<Record<string, unknown>> {
  private readonly counter: RateLimitCounter

  constructor(ctx: CounterState, env: Record<string, unknown>) {
    super(ctx, env)
    const sql = ctx.storage.sql
    sql.exec(`CREATE TABLE IF NOT EXISTS windows (window_ms INTEGER PRIMARY KEY, id TEXT NOT NULL, rate_limit INTEGER NOT NULL, admitted INTEGER NOT NULL, rejected INTEGER NOT NULL, reset_at INTEGER NOT NULL)`)
    this.counter = createRateLimitCounter({
      read: () => sql.exec(`SELECT ${columns} FROM windows`).toArray().map(row => ({
        admitted: Number(row.admitted),
        id: String(row.id),
        limit: Number(row.rate_limit),
        rejected: Number(row.rejected),
        resetAt: Number(row.reset_at),
        windowMs: Number(row.window_ms),
      })),
      setAlarm: (time) => {
        void ctx.storage.setAlarm(time)
      },
      write: (windows) => {
        sql.exec("DELETE FROM windows")
        for (const window of windows) {
          sql.exec(`INSERT INTO windows (${columns}) VALUES (?, ?, ?, ?, ?, ?)`, window.windowMs, window.id, window.limit, window.admitted, window.rejected, window.resetAt)
        }
      },
    })
  }

  consume(limit: number, windowMs: number): RateLimitDriverResult {
    return this.counter.consume(limit, windowMs)
  }

  peek(windowMs: number): RateLimitDriverPeekResult {
    return this.counter.peek(windowMs)
  }

  refund(windowMs: number, token: string): void {
    this.counter.refund(windowMs, token)
  }

  reset(windowMs?: number): void {
    this.counter.reset(windowMs)
  }

  windows(): RateLimitCounterWindow[] {
    return this.counter.windows()
  }

  alarm(): void {
    this.counter.alarm()
  }
}
