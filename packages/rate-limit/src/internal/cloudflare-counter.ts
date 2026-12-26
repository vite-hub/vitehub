/**
 * SQLite-backed counter store for the `ViteHubRateLimit` Durable Object.
 *
 * Keeps live fixed and sliding windows in memory after the first read from SQLite, and writes only changed window
 * rows and individual `sliding_hits` rows so each `consume()` avoids full table rewrites and JSON serialization.
 * Reads legacy `sliding_windows.hits` JSON on wake-up and migrates those hits into `sliding_hits` on the first write.
 * Invalidates the in-memory cache if a SQLite write throws so the next call reloads from storage.
 */
import { createRateLimitCounter } from "./durable-object-counter.ts"

import type {
  RateLimitCounter,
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

interface PersistedSlidingWindow {
  hits: Map<string, RateLimitCounterHit>
  id: string
  legacyJson: boolean
  limit: number
  persistedHitIds: Set<string>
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

function fixedChanged(previous: RateLimitCounterWindow | undefined, next: RateLimitCounterWindow): boolean {
  return !previous
    || previous.id !== next.id
    || previous.limit !== next.limit
    || previous.admitted !== next.admitted
    || previous.rejected !== next.rejected
    || previous.resetAt !== next.resetAt
}

function slidingMetaChanged(previous: PersistedSlidingWindow | undefined, next: RateLimitCounterSlidingWindow): boolean {
  return !previous
    || previous.legacyJson
    || previous.id !== next.id
    || previous.limit !== next.limit
    || previous.rejected !== next.rejected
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
  let loaded = !fixedTable && !slidingTable && !slidingHitsTable
  const persistedFixed = new Map<number, RateLimitCounterWindow>()
  const persistedSliding = new Map<number, PersistedSlidingWindow>()

  const ensureLoaded = (): void => {
    if (loaded) return
    persistedFixed.clear()
    persistedSliding.clear()
    if (fixedTable) {
      for (const row of sql.exec(`SELECT ${fixedColumns} FROM windows`).toArray()) {
        const window: RateLimitCounterWindow = {
          admitted: Number(row.admitted),
          id: String(row.id),
          limit: Number(row.rate_limit),
          rejected: Number(row.rejected),
          resetAt: Number(row.reset_at),
          windowMs: Number(row.window_ms),
        }
        persistedFixed.set(window.windowMs, window)
      }
    }
    if (slidingTable) {
      for (const row of sql.exec(`SELECT ${slidingColumns} FROM sliding_windows`).toArray()) {
        const legacyHits = parseHits(String(row.hits))
        const hits = new Map<string, RateLimitCounterHit>()
        for (const hit of legacyHits) hits.set(hit.id, hit)
        const windowMs = Number(row.window_ms)
        persistedSliding.set(windowMs, {
          hits,
          id: String(row.id),
          legacyJson: legacyHits.length > 0,
          limit: Number(row.rate_limit),
          persistedHitIds: new Set(),
          rejected: Number(row.rejected),
          windowMs,
        })
      }
    }
    if (slidingHitsTable) {
      for (const row of sql.exec(`SELECT ${slidingHitColumns} FROM sliding_hits ORDER BY rowid`).toArray()) {
        const windowMs = Number(row.window_ms)
        const entry = persistedSliding.get(windowMs)
        if (!entry) continue
        const hit: RateLimitCounterHit = { at: Number(row.at), cost: Number(row.cost), id: String(row.id) }
        entry.hits.set(hit.id, hit)
        entry.persistedHitIds.add(hit.id)
      }
    }
    loaded = true
  }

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

  return createRateLimitCounter({
    clear: () => {
      fixedTable = false
      slidingTable = false
      slidingHitsTable = false
      loaded = true
      persistedFixed.clear()
      persistedSliding.clear()
      void ctx.storage.deleteAll()
    },
    read: () => {
      ensureLoaded()
      return {
        fixed: [...persistedFixed.values()].map(window => ({ ...window })),
        sliding: [...persistedSliding.values()].map(window => ({
          hits: [...window.hits.values()],
          id: window.id,
          limit: window.limit,
          rejected: window.rejected,
          windowMs: window.windowMs,
        })),
      }
    },
    setAlarm: (time) => {
      void ctx.storage.setAlarm(time)
    },
    write: (state: RateLimitCounterState) => {
      ensureLoaded()
      try {
        if (state.fixed.length === 0) {
          if (fixedTable && persistedFixed.size > 0) {
            sql.exec("DELETE FROM windows")
            persistedFixed.clear()
          }
        }
        else {
          const nextFixedKeys = new Set<number>()
          for (const window of state.fixed) {
            nextFixedKeys.add(window.windowMs)
            if (fixedChanged(persistedFixed.get(window.windowMs), window)) {
              ensureFixedTable()
              sql.exec(
                `INSERT OR REPLACE INTO windows (${fixedColumns}) VALUES (?, ?, ?, ?, ?, ?)`,
                window.windowMs,
                window.id,
                window.limit,
                window.admitted,
                window.rejected,
                window.resetAt,
              )
              persistedFixed.set(window.windowMs, { ...window })
            }
          }
          if (fixedTable && persistedFixed.size > nextFixedKeys.size) {
            for (const windowMs of persistedFixed.keys()) {
              if (nextFixedKeys.has(windowMs)) continue
              sql.exec("DELETE FROM windows WHERE window_ms = ?", windowMs)
              persistedFixed.delete(windowMs)
            }
          }
        }

        if (state.sliding.length === 0) {
          if (slidingTable && persistedSliding.size > 0) {
            sql.exec("DELETE FROM sliding_windows")
            if (slidingHitsTable) sql.exec("DELETE FROM sliding_hits")
            persistedSliding.clear()
          }
        }
        else {
          const nextSlidingKeys = new Set<number>()
          for (const window of state.sliding) {
            nextSlidingKeys.add(window.windowMs)
            let previous = persistedSliding.get(window.windowMs)
            if (slidingMetaChanged(previous, window)) {
              ensureSlidingTables()
              sql.exec(
                `INSERT OR REPLACE INTO sliding_windows (${slidingColumns}) VALUES (?, ?, ?, ?, '[]')`,
                window.windowMs,
                window.id,
                window.limit,
                window.rejected,
              )
              if (!previous) {
                previous = {
                  hits: new Map(),
                  id: window.id,
                  legacyJson: false,
                  limit: window.limit,
                  persistedHitIds: new Set(),
                  rejected: window.rejected,
                  windowMs: window.windowMs,
                }
                persistedSliding.set(window.windowMs, previous)
              }
              else {
                previous.id = window.id
                previous.limit = window.limit
                previous.rejected = window.rejected
                previous.legacyJson = false
              }
            }
            if (previous) {
              for (const hit of window.hits) {
                if (previous.persistedHitIds.has(hit.id)) continue
                ensureSlidingTables()
                sql.exec(`INSERT INTO sliding_hits (${slidingHitColumns}) VALUES (?, ?, ?, ?)`, window.windowMs, hit.at, hit.cost, hit.id)
                previous.persistedHitIds.add(hit.id)
                previous.hits.set(hit.id, hit)
              }
              if (previous.hits.size > window.hits.length) {
                const keep = new Set<string>()
                let minKeptAt = Number.POSITIVE_INFINITY
                for (const hit of window.hits) {
                  keep.add(hit.id)
                  if (hit.at < minKeptAt) minKeptAt = hit.at
                }
                const removedPersisted: RateLimitCounterHit[] = []
                let maxRemovedAt = Number.NEGATIVE_INFINITY
                for (const [hitId, hit] of previous.hits) {
                  if (keep.has(hitId)) continue
                  previous.hits.delete(hitId)
                  if (previous.persistedHitIds.delete(hitId)) {
                    removedPersisted.push(hit)
                    if (hit.at > maxRemovedAt) maxRemovedAt = hit.at
                  }
                }
                if (removedPersisted.length > 0 && slidingHitsTable) {
                  if (removedPersisted.length > 1 && maxRemovedAt < minKeptAt) {
                    sql.exec("DELETE FROM sliding_hits WHERE window_ms = ? AND at <= ?", window.windowMs, maxRemovedAt)
                  }
                  else {
                    for (const hit of removedPersisted) {
                      sql.exec("DELETE FROM sliding_hits WHERE window_ms = ? AND id = ?", window.windowMs, hit.id)
                    }
                  }
                }
              }
            }
          }
          if (slidingTable && persistedSliding.size > nextSlidingKeys.size) {
            for (const windowMs of persistedSliding.keys()) {
              if (nextSlidingKeys.has(windowMs)) continue
              sql.exec("DELETE FROM sliding_windows WHERE window_ms = ?", windowMs)
              if (slidingHitsTable) sql.exec("DELETE FROM sliding_hits WHERE window_ms = ?", windowMs)
              persistedSliding.delete(windowMs)
            }
          }
        }
      }
      catch (error) {
        loaded = false
        persistedFixed.clear()
        persistedSliding.clear()
        throw error
      }
    },
  })
}
