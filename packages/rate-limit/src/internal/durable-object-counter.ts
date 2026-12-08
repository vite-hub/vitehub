import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

import type { RateLimitDriverPeekResult, RateLimitDriverResult } from "../types.ts"

/** The Durable Object binding that counts Rate Limits on the Cloudflare host. */
export const rateLimitDurableObjectBinding = "VITEHUB_RATE_LIMIT"
export const rateLimitDurableObjectClassName = "ViteHubRateLimit"
export const rateLimitDurableObjectMigrationTag = "vitehub-rate-limit-v1"

/** One fixed window of one key. `id` changes with each new window, so a refund cannot credit a later window. */
export interface RateLimitCounterWindow {
  admitted: number
  id: string
  limit: number
  rejected: number
  resetAt: number
  windowMs: number
}

/** The state of one Durable Object. Each call reads and writes it synchronously, so two calls cannot interleave. */
export interface RateLimitCounterStore {
  /** Deletes all state of the Durable Object, so an idle key keeps no storage. */
  clear: () => void
  read: () => RateLimitCounterWindow[]
  /** Runs `alarm()` of the Durable Object at `time`. */
  setAlarm: (time: number) => void
  write: (windows: RateLimitCounterWindow[]) => void
}

export interface RateLimitCounterOptions {
  newId?: () => string
  now?: () => number
}

/** The id of the Durable Object that counts one key of one Rate Limit. */
export function rateLimitDurableObjectName(namespace: string | undefined, name: string | undefined, key: string): string {
  return JSON.stringify([namespace ?? "", name ?? "default", key])
}

function windowEnd(timestamp: number, windowMs: number): number {
  const resetAt = Math.floor(timestamp / windowMs) * windowMs + windowMs
  if (!Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0045({ message: "[vitehub] Durable Object Rate Limit fixed-window end must be a positive timestamp at most 8640000000000000 milliseconds." })
  }
  return resetAt
}

function used(window: RateLimitCounterWindow): number {
  return window.admitted + window.rejected
}

/**
 * Fixed-window counters of one key, one window for each window length. It follows the `kv` driver: a rejected request
 * counts in `used` but does not hold a slot, and a refund gives back a slot only in the window that admitted the request.
 */
export function createRateLimitCounter(store: RateLimitCounterStore, options: RateLimitCounterOptions = {}) {
  const now = options.now ?? Date.now
  const newId = options.newId ?? (() => crypto.randomUUID())

  function live(timestamp: number): RateLimitCounterWindow[] {
    return store.read().filter(window => window.resetAt > timestamp)
  }

  function save(windows: RateLimitCounterWindow[], alarm: boolean): void {
    store.write(windows)
    if (alarm && windows.length) store.setAlarm(Math.min(...windows.map(window => window.resetAt)))
  }

  return {
    alarm(): void {
      const windows = live(now())
      if (windows.length) save(windows, true)
      else store.clear()
    },
    consume(limit: number, windowMs: number, cost = 1): RateLimitDriverResult {
      const timestamp = now()
      const resetAt = windowEnd(timestamp, windowMs)
      const windows = live(timestamp)
      let window = windows.find(candidate => candidate.windowMs === windowMs)
      const created = !window
      if (!window) {
        window = { admitted: 0, id: newId(), limit, rejected: 0, resetAt, windowMs }
        windows.push(window)
      }
      window.limit = limit
      if (window.admitted + cost > limit) {
        window.rejected += cost
        save(windows, created)
        return { allowed: false, remaining: Math.max(0, limit - window.admitted), resetAt, retryAfter: Math.max(1, Math.ceil((resetAt - timestamp) / 1_000)), used: used(window) }
      }
      window.admitted += cost
      save(windows, created)
      return { allowed: true, refundToken: window.id, remaining: limit - window.admitted, resetAt, used: used(window) }
    },
    peek(windowMs: number): RateLimitDriverPeekResult & { admitted: number } {
      const window = live(now()).find(candidate => candidate.windowMs === windowMs)
      return window ? { admitted: window.admitted, resetAt: window.resetAt, used: used(window) } : { admitted: 0, resetAt: undefined, used: 0 }
    },
    refund(windowMs: number, token: string, cost = 1): void {
      const windows = live(now())
      const window = windows.find(candidate => candidate.windowMs === windowMs && candidate.id === token)
      if (!window || window.admitted === 0) return
      window.admitted = Math.max(0, window.admitted - cost)
      save(windows, false)
    },
    reset(windowMs?: number): void {
      save(windowMs === undefined ? [] : live(now()).filter(window => window.windowMs !== windowMs), false)
    },
    windows(): RateLimitCounterWindow[] {
      return live(now())
    },
  }
}

export type RateLimitCounter = ReturnType<typeof createRateLimitCounter>
