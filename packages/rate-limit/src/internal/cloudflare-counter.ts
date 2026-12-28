/**
 * SQLite-backed counter store for the `ViteHubRateLimit` Durable Object.
 *
 * Applies incremental window and `sliding_hits` deltas from `createRateLimitCounter` directly to SQLite so each
 * `consume()` avoids full table rewrites, JSON serialization, and full-window scans.
 * Reads legacy `sliding_windows.hits` JSON on wake-up and migrates those hits into `sliding_hits` on the first write.
 */
import { createRateLimitCounter } from "./durable-object-counter.ts"

import type {
  RateLimitCounter,
  RateLimitCounterDelta,
  RateLimitCounterHit,
  RateLimitCounterSlidingWindow,
  RateLimitCounterState,
  RateLimitCounterWindow,
} from "./durable-object-counter.ts"

export type SqlValue = number | string | null

export interface CloudflareCounterState {
  storage: {
    deleteAll: () => Promise<void>
    setAlarm: (time: number) => Promise<void>
    sql: { exec: (query: string, ...bindings: SqlValue[]) => { toArray: () => Record<string, SqlValue>[] } }
  }
}

interface LegacySlidingWindow {
  hits: RateLimitCounterHit[]
  id: string
  limit: number
  rejected: number
  windowMs: number
}

const fixedColumns = "window_ms, id, rate_limit, admitted, rejected, reset_at"
const slidingColumns = "window_ms, id, rate_limit, rejected, hits"
const slidingHitColumns = "window_ms, at, cost, id"

function parseHits(raw: string): RateLimitCounterHit[] {
  if (raw === "[]" || raw === "") return []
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

export function createCloudflareRateLimitCounter(ctx: CloudflareCounterState): RateLimitCounter {
  const sql = ctx.storage.sql
  const tables = new Set(
    sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('windows', 'sliding_windows', 'sliding_hits')")
      .toArray()
      .map(row => String(row.name)),
  )
  let fixedTable = tables.has("windows")
  let slidingTable = tables.has("sliding_windows")
  let slidingHitsTable = tables.has("sliding_hits")
  const legacyWindows = new Map<number, LegacySlidingWindow>()

  const ensureFixedTable = (): void => {
    if (fixedTable) return
    sql.exec("CREATE TABLE IF NOT EXISTS windows (window_ms INTEGER PRIMARY KEY, id TEXT NOT NULL, rate_limit INTEGER NOT NULL, admitted INTEGER NOT NULL, rejected INTEGER NOT NULL, reset_at INTEGER NOT NULL)")
    fixedTable = true
  }

  const ensureSlidingTables = (): void => {
    if (!slidingTable) {
      sql.exec("CREATE TABLE IF NOT EXISTS sliding_windows (window_ms INTEGER PRIMARY KEY, id TEXT NOT NULL, rate_limit INTEGER NOT NULL, rejected INTEGER NOT NULL, hits TEXT NOT NULL)")
      slidingTable = true
    }
    if (!slidingHitsTable) {
      sql.exec("CREATE TABLE IF NOT EXISTS sliding_hits (window_ms INTEGER NOT NULL, at INTEGER NOT NULL, cost INTEGER NOT NULL, id TEXT NOT NULL)")
      sql.exec("CREATE INDEX IF NOT EXISTS sliding_hits_window_at ON sliding_hits (window_ms, at)")
      slidingHitsTable = true
    }
  }

  const migrateLegacy = (windowMs: number, skipMeta = false): void => {
    const legacy = legacyWindows.get(windowMs)
    if (!legacy) return
    ensureSlidingTables()
    if (!skipMeta) {
      sql.exec(
        `INSERT OR REPLACE INTO sliding_windows (${slidingColumns}) VALUES (?, ?, ?, ?, '[]')`,
        legacy.windowMs,
        legacy.id,
        legacy.limit,
        legacy.rejected,
      )
    }
    for (const hit of legacy.hits) {
      sql.exec(`INSERT INTO sliding_hits (${slidingHitColumns}) VALUES (?, ?, ?, ?)`, windowMs, hit.at, hit.cost, hit.id)
    }
    legacyWindows.delete(windowMs)
  }

  return createRateLimitCounter({
    apply: (delta: RateLimitCounterDelta) => {
      try {
        if (delta.deleteAllFixed) {
          if (fixedTable) sql.exec("DELETE FROM windows")
        }
        else if (delta.deleteFixed && fixedTable) {
          const replaced = delta.putFixed ? new Set(delta.putFixed.map(window => window.windowMs)) : undefined
          for (const windowMs of delta.deleteFixed) {
            if (replaced?.has(windowMs)) continue
            sql.exec("DELETE FROM windows WHERE window_ms = ?", windowMs)
          }
        }
        if (delta.putFixed) {
          ensureFixedTable()
          for (const window of delta.putFixed) {
            sql.exec(
              `INSERT OR REPLACE INTO windows (${fixedColumns}) VALUES (?, ?, ?, ?, ?, ?)`,
              window.windowMs,
              window.id,
              window.limit,
              window.admitted,
              window.rejected,
              window.resetAt,
            )
          }
        }

        if (delta.deleteAllSliding) {
          if (slidingTable) sql.exec("DELETE FROM sliding_windows")
          if (slidingHitsTable) sql.exec("DELETE FROM sliding_hits")
          legacyWindows.clear()
        }
        else if (delta.deleteSliding) {
          const replaced = delta.putSlidingMeta ? new Set(delta.putSlidingMeta.map(window => window.windowMs)) : undefined
          for (const windowMs of delta.deleteSliding) {
            if (slidingTable && !replaced?.has(windowMs)) sql.exec("DELETE FROM sliding_windows WHERE window_ms = ?", windowMs)
            if (slidingHitsTable) sql.exec("DELETE FROM sliding_hits WHERE window_ms = ?", windowMs)
            legacyWindows.delete(windowMs)
          }
        }
        if (delta.putSlidingMeta) {
          ensureSlidingTables()
          for (const window of delta.putSlidingMeta) {
            sql.exec(
              `INSERT OR REPLACE INTO sliding_windows (${slidingColumns}) VALUES (?, ?, ?, ?, '[]')`,
              window.windowMs,
              window.id,
              window.limit,
              window.rejected,
            )
            migrateLegacy(window.windowMs, true)
          }
        }
        if (delta.pruneSlidingBefore) {
          for (const { maxAt, windowMs } of delta.pruneSlidingBefore) {
            migrateLegacy(windowMs)
            if (slidingHitsTable) sql.exec("DELETE FROM sliding_hits WHERE window_ms = ? AND at <= ?", windowMs, maxAt)
          }
        }
        if (delta.removeSlidingHits) {
          for (const { hit, windowMs } of delta.removeSlidingHits) {
            migrateLegacy(windowMs)
            if (slidingHitsTable) sql.exec("DELETE FROM sliding_hits WHERE window_ms = ? AND at = ? AND id = ?", windowMs, hit.at, hit.id)
          }
        }
        if (delta.addSlidingHits) {
          ensureSlidingTables()
          for (const { hit, windowMs } of delta.addSlidingHits) {
            migrateLegacy(windowMs)
            sql.exec(`INSERT INTO sliding_hits (${slidingHitColumns}) VALUES (?, ?, ?, ?)`, windowMs, hit.at, hit.cost, hit.id)
          }
        }
      }
      catch (error) {
        legacyWindows.clear()
        throw error
      }
    },
    clear: () => {
      fixedTable = false
      slidingTable = false
      slidingHitsTable = false
      legacyWindows.clear()
      void ctx.storage.deleteAll()
    },
    read: (): RateLimitCounterState => {
      legacyWindows.clear()
      const fixed: RateLimitCounterWindow[] = []
      if (fixedTable) {
        for (const row of sql.exec(`SELECT ${fixedColumns} FROM windows`).toArray()) {
          fixed.push({
            admitted: Number(row.admitted),
            id: String(row.id),
            limit: Number(row.rate_limit),
            rejected: Number(row.rejected),
            resetAt: Number(row.reset_at),
            windowMs: Number(row.window_ms),
          })
        }
      }
      const slidingByWindow = new Map<number, RateLimitCounterSlidingWindow>()
      const hitMaps = new Map<number, Map<string, RateLimitCounterHit>>()
      const persistedIds = new Map<number, Set<string>>()
      if (slidingTable) {
        for (const row of sql.exec(`SELECT ${slidingColumns} FROM sliding_windows`).toArray()) {
          const legacyHits = parseHits(String(row.hits))
          const hitsById = new Map<string, RateLimitCounterHit>()
          for (const hit of legacyHits) hitsById.set(hit.id, hit)
          const windowMs = Number(row.window_ms)
          const window: RateLimitCounterSlidingWindow = {
            hits: [],
            id: String(row.id),
            limit: Number(row.rate_limit),
            rejected: Number(row.rejected),
            windowMs,
          }
          slidingByWindow.set(windowMs, window)
          hitMaps.set(windowMs, hitsById)
          if (legacyHits.length > 0) {
            legacyWindows.set(windowMs, { hits: legacyHits, id: window.id, limit: window.limit, rejected: window.rejected, windowMs })
            persistedIds.set(windowMs, new Set())
          }
        }
      }
      if (slidingHitsTable) {
        for (const row of sql.exec(`SELECT ${slidingHitColumns} FROM sliding_hits ORDER BY window_ms, at, rowid`).toArray()) {
          const windowMs = Number(row.window_ms)
          const hitsById = hitMaps.get(windowMs)
          if (!hitsById) continue
          const hit: RateLimitCounterHit = { at: Number(row.at), cost: Number(row.cost), id: String(row.id) }
          hitsById.set(hit.id, hit)
          persistedIds.get(windowMs)?.add(hit.id)
        }
      }
      for (const [windowMs, legacy] of legacyWindows) {
        const alreadyPersisted = persistedIds.get(windowMs)
        if (alreadyPersisted && alreadyPersisted.size > 0) {
          legacy.hits = legacy.hits.filter(hit => !alreadyPersisted.has(hit.id))
        }
      }
      const sliding: RateLimitCounterSlidingWindow[] = []
      for (const [windowMs, window] of slidingByWindow) {
        window.hits = [...hitMaps.get(windowMs)!.values()]
        sliding.push(window)
      }
      return { fixed, sliding }
    },
    setAlarm: (time) => {
      void ctx.storage.setAlarm(time)
    },
  })
}
