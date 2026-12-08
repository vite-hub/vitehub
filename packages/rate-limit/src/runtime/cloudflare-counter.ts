import { DurableObject } from "cloudflare:workers"

import { createRateLimitCounter } from "../internal/durable-object-counter.ts"

import type { RateLimitDriverResult } from "../types.ts"
import type { RateLimitCounter, RateLimitCounterWindow } from "../internal/durable-object-counter.ts"

type SqlValue = number | string | null

interface CounterState {
  storage: {
    deleteAll: () => Promise<void>
    setAlarm: (time: number) => Promise<void>
    sql: { exec: (query: string, ...bindings: SqlValue[]) => { toArray: () => Record<string, SqlValue>[] } }
  }
}

const columns = "window_ms, id, rate_limit, admitted, rejected, reset_at"

/**
 * Counts the fixed windows of one Rate Limit key. The Rate Limit build exports it from the Worker and binds it as
 * `VITEHUB_RATE_LIMIT`, with one instance for each Rate Limit name and key. It keeps its windows in SQLite and creates
 * the table on the first write. An alarm deletes the windows that ended, and deletes all storage when no window is live.
 */
export class ViteHubRateLimit extends DurableObject<Record<string, unknown>> {
  private readonly counter: RateLimitCounter

  constructor(ctx: CounterState, env: Record<string, unknown>) {
    super(ctx, env)
    const sql = ctx.storage.sql
    let table = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'windows'").toArray().length > 0
    this.counter = createRateLimitCounter({
      clear: () => {
        table = false
        void ctx.storage.deleteAll()
      },
      read: () => table
        ? sql.exec(`SELECT ${columns} FROM windows`).toArray().map(row => ({
            admitted: Number(row.admitted),
            id: String(row.id),
            limit: Number(row.rate_limit),
            rejected: Number(row.rejected),
            resetAt: Number(row.reset_at),
            windowMs: Number(row.window_ms),
          }))
        : [],
      setAlarm: (time) => {
        void ctx.storage.setAlarm(time)
      },
      write: (windows) => {
        if (!table) {
          if (!windows.length) return
          sql.exec(`CREATE TABLE IF NOT EXISTS windows (window_ms INTEGER PRIMARY KEY, id TEXT NOT NULL, rate_limit INTEGER NOT NULL, admitted INTEGER NOT NULL, rejected INTEGER NOT NULL, reset_at INTEGER NOT NULL)`)
          table = true
        }
        sql.exec("DELETE FROM windows")
        for (const window of windows) {
          sql.exec(`INSERT INTO windows (${columns}) VALUES (?, ?, ?, ?, ?, ?)`, window.windowMs, window.id, window.limit, window.admitted, window.rejected, window.resetAt)
        }
      },
    })
  }

  consume(limit: number, windowMs: number, cost?: number): RateLimitDriverResult {
    return this.counter.consume(limit, windowMs, cost)
  }

  peek(windowMs: number): ReturnType<RateLimitCounter["peek"]> {
    return this.counter.peek(windowMs)
  }

  refund(windowMs: number, token: string, cost?: number): void {
    this.counter.refund(windowMs, token, cost)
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
