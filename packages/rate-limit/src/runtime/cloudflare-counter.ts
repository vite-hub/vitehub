import { DurableObject } from "cloudflare:workers"

import { createRateLimitCounter } from "../internal/durable-object-counter.ts"

import type { RateLimitDriverResult } from "../types.ts"
import type { RateLimitCounter, RateLimitCounterAlgorithm, RateLimitCounterHit, RateLimitCounterWindow } from "../internal/durable-object-counter.ts"

type SqlValue = number | string | null

interface CounterState {
  storage: {
    deleteAll: () => Promise<void>
    setAlarm: (time: number) => Promise<void>
    sql: { exec: (query: string, ...bindings: SqlValue[]) => { toArray: () => Record<string, SqlValue>[] } }
  }
}

const fixedColumns = "window_ms, id, rate_limit, admitted, rejected, reset_at"
const slidingColumns = "window_ms, id, rate_limit, rejected, hits"

function serializeHits(hits: readonly RateLimitCounterHit[]): string {
  return JSON.stringify(hits.map(hit => [hit.at, hit.cost, hit.id]))
}

function parseHits(raw: string): RateLimitCounterHit[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) return []
  const hits: RateLimitCounterHit[] = []
  for (const item of parsed) {
    if (Array.isArray(item) && item.length === 3 && typeof item[0] === "number" && typeof item[1] === "number" && typeof item[2] === "string") {
      hits.push({ at: item[0], cost: item[1], id: item[2] })
    }
  }
  return hits
}

/**
 * Counts the fixed and sliding windows of one Rate Limit key. The Rate Limit build exports it from the Worker and binds
 * it as `VITEHUB_RATE_LIMIT`, with one instance for each Rate Limit name and key. It keeps its windows in SQLite and
 * creates each table on the first write. An alarm deletes the windows that ended, and deletes all storage when no window is live.
 */
export class ViteHubRateLimit extends DurableObject<Record<string, unknown>> {
  private readonly counter: RateLimitCounter

  constructor(ctx: CounterState, env: Record<string, unknown>) {
    super(ctx, env)
    const sql = ctx.storage.sql
    const tables = new Set(
      sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('windows', 'sliding_windows')")
        .toArray()
        .map(row => String(row.name)),
    )
    let fixedTable = tables.has("windows")
    let slidingTable = tables.has("sliding_windows")
    this.counter = createRateLimitCounter({
      clear: () => {
        fixedTable = false
        slidingTable = false
        void ctx.storage.deleteAll()
      },
      read: () => ({
        fixed: fixedTable
          ? sql.exec(`SELECT ${fixedColumns} FROM windows`).toArray().map(row => ({
              admitted: Number(row.admitted),
              id: String(row.id),
              limit: Number(row.rate_limit),
              rejected: Number(row.rejected),
              resetAt: Number(row.reset_at),
              windowMs: Number(row.window_ms),
            }))
          : [],
        sliding: slidingTable
          ? sql.exec(`SELECT ${slidingColumns} FROM sliding_windows`).toArray().map(row => ({
              hits: parseHits(String(row.hits)),
              id: String(row.id),
              limit: Number(row.rate_limit),
              rejected: Number(row.rejected),
              windowMs: Number(row.window_ms),
            }))
          : [],
      }),
      setAlarm: (time) => {
        void ctx.storage.setAlarm(time)
      },
      write: (state) => {
        if (fixedTable || state.fixed.length > 0) {
          if (!fixedTable) {
            sql.exec("CREATE TABLE IF NOT EXISTS windows (window_ms INTEGER PRIMARY KEY, id TEXT NOT NULL, rate_limit INTEGER NOT NULL, admitted INTEGER NOT NULL, rejected INTEGER NOT NULL, reset_at INTEGER NOT NULL)")
            fixedTable = true
          }
          sql.exec("DELETE FROM windows")
          for (const window of state.fixed) {
            sql.exec(`INSERT INTO windows (${fixedColumns}) VALUES (?, ?, ?, ?, ?, ?)`, window.windowMs, window.id, window.limit, window.admitted, window.rejected, window.resetAt)
          }
        }
        if (slidingTable || state.sliding.length > 0) {
          if (!slidingTable) {
            sql.exec("CREATE TABLE IF NOT EXISTS sliding_windows (window_ms INTEGER PRIMARY KEY, id TEXT NOT NULL, rate_limit INTEGER NOT NULL, rejected INTEGER NOT NULL, hits TEXT NOT NULL)")
            slidingTable = true
          }
          sql.exec("DELETE FROM sliding_windows")
          for (const window of state.sliding) {
            sql.exec(`INSERT INTO sliding_windows (${slidingColumns}) VALUES (?, ?, ?, ?, ?)`, window.windowMs, window.id, window.limit, window.rejected, serializeHits(window.hits))
          }
        }
      },
    })
  }

  consume(limit: number, windowMs: number, cost?: number, algorithm?: RateLimitCounterAlgorithm): RateLimitDriverResult {
    return this.counter.consume(limit, windowMs, cost, algorithm)
  }

  peek(windowMs: number, algorithm?: RateLimitCounterAlgorithm): ReturnType<RateLimitCounter["peek"]> {
    return this.counter.peek(windowMs, algorithm)
  }

  refund(windowMs: number, token: string, cost?: number, algorithm?: RateLimitCounterAlgorithm): void {
    this.counter.refund(windowMs, token, cost, algorithm)
  }

  reset(windowMs?: number, algorithm?: RateLimitCounterAlgorithm): void {
    this.counter.reset(windowMs, algorithm)
  }

  windows(): RateLimitCounterWindow[] {
    return this.counter.windows()
  }

  alarm(): void {
    this.counter.alarm()
  }
}
