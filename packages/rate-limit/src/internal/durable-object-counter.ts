import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

import type { RateLimitDriverPeekResult, RateLimitDriverResult } from "../types.ts"

/** The Durable Object binding that counts Rate Limits on the Cloudflare host. */
export const rateLimitDurableObjectBinding = "VITEHUB_RATE_LIMIT"
export const rateLimitDurableObjectClassName = "ViteHubRateLimit"
export const rateLimitDurableObjectMigrationTag = "vitehub-rate-limit-v1"

export type RateLimitCounterAlgorithm = "fixed-window" | "sliding-window"

/** One fixed window of one key. `id` changes with each new window, so a refund cannot credit a later window. */
export interface RateLimitCounterWindow {
  admitted: number
  id: string
  limit: number
  rejected: number
  resetAt: number
  windowMs: number
}

/** One admitted request in a sliding window. */
export interface RateLimitCounterHit {
  at: number
  cost: number
  id: string
}

/** One sliding window of one key. `id` changes when a new window starts after a reset or expiry. */
export interface RateLimitCounterSlidingWindow {
  hits: RateLimitCounterHit[]
  id: string
  limit: number
  rejected: number
  windowMs: number
}

/** The persisted windows of one Durable Object. */
export interface RateLimitCounterState {
  fixed: RateLimitCounterWindow[]
  sliding: RateLimitCounterSlidingWindow[]
}

/** The state of one Durable Object. Each call reads and writes it synchronously, so two calls cannot interleave. */
export interface RateLimitCounterStore {
  /** Deletes all state of the Durable Object, so an idle key keeps no storage. */
  clear: () => void
  read: () => RateLimitCounterState
  /** Runs `alarm()` of the Durable Object at `time`. */
  setAlarm: (time: number) => void
  write: (state: RateLimitCounterState) => void
}

export interface RateLimitCounterOptions {
  newId?: () => string
  now?: () => number
}

/** The id of the Durable Object that counts one key of one Rate Limit. */
export function rateLimitDurableObjectName(namespace: string | undefined, name: string | undefined, key: string): string {
  return JSON.stringify([namespace ?? "", name ?? "default", key])
}

function assertTimestamp(resetAt: number): number {
  if (!Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0045({ message: "[vitehub] Durable Object Rate Limit window end must be a positive timestamp at most 8640000000000000 milliseconds." })
  }
  return resetAt
}

function windowEnd(timestamp: number, windowMs: number): number {
  return assertTimestamp(Math.floor(timestamp / windowMs) * windowMs + windowMs)
}

function seconds(milliseconds: number): number {
  return Math.max(1, Math.ceil(milliseconds / 1_000))
}

function fixedUsed(window: RateLimitCounterWindow): number {
  return window.admitted + window.rejected
}

function slidingAdmitted(window: RateLimitCounterSlidingWindow): number {
  return window.hits.reduce((sum, hit) => sum + hit.cost, 0)
}

function slidingExpiry(window: RateLimitCounterSlidingWindow): number {
  return window.hits.at(-1)!.at + window.windowMs
}

/**
 * Fixed-window and sliding-window counters of one key, one window for each algorithm and window length.
 * A rejected request counts in `used` but does not hold a slot, and a refund gives back a slot only in the window that admitted the request.
 */
export function createRateLimitCounter(store: RateLimitCounterStore, options: RateLimitCounterOptions = {}) {
  const now = options.now ?? Date.now
  const newId = options.newId ?? (() => crypto.randomUUID())

  function live(timestamp: number): RateLimitCounterState {
    const state = store.read()
    const fixed = state.fixed.filter(window => window.resetAt > timestamp)
    const sliding: RateLimitCounterSlidingWindow[] = []
    for (const window of state.sliding) {
      const hits = window.hits.filter(hit => hit.at > timestamp - window.windowMs)
      if (hits.length > 0) sliding.push({ ...window, hits })
    }
    return { fixed, sliding }
  }

  function save(state: RateLimitCounterState, alarm: boolean): void {
    store.write(state)
    if (!alarm) return
    const expiries = [
      ...state.fixed.map(window => window.resetAt),
      ...state.sliding.map(slidingExpiry),
    ]
    if (expiries.length > 0) store.setAlarm(Math.min(...expiries))
  }

  function consumeFixed(limit: number, windowMs: number, cost: number): RateLimitDriverResult {
    const timestamp = now()
    const resetAt = windowEnd(timestamp, windowMs)
    const state = live(timestamp)
    let window = state.fixed.find(candidate => candidate.windowMs === windowMs)
    const created = !window
    if (!window) {
      window = { admitted: 0, id: newId(), limit, rejected: 0, resetAt, windowMs }
      state.fixed.push(window)
    }
    window.limit = limit
    if (window.admitted + cost > limit) {
      window.rejected += cost
      save(state, created)
      return { allowed: false, remaining: Math.max(0, limit - window.admitted), resetAt, retryAfter: seconds(resetAt - timestamp), used: fixedUsed(window) }
    }
    window.admitted += cost
    save(state, created)
    return { allowed: true, refundToken: window.id, remaining: limit - window.admitted, resetAt, used: fixedUsed(window) }
  }

  function consumeSliding(limit: number, windowMs: number, cost: number): RateLimitDriverResult {
    const timestamp = now()
    const expiresAt = assertTimestamp(timestamp + windowMs)
    const state = live(timestamp)
    let window = state.sliding.find(candidate => candidate.windowMs === windowMs)
    const admitted = window ? slidingAdmitted(window) : 0
    if (admitted + cost > limit) {
      if (!window) {
        return { allowed: false, remaining: Math.max(0, limit - admitted), resetAt: expiresAt, retryAfter: seconds(windowMs), used: cost }
      }
      window.limit = limit
      window.rejected += cost
      let freed = 0
      let retryAt = expiresAt
      for (const hit of window.hits) {
        freed += hit.cost
        if (admitted - freed + cost <= limit) {
          retryAt = hit.at + windowMs
          break
        }
      }
      const resetAt = assertTimestamp(window.hits[0]!.at + windowMs)
      save(state, false)
      return { allowed: false, remaining: Math.max(0, limit - admitted), resetAt, retryAfter: seconds(retryAt - timestamp), used: admitted + window.rejected }
    }
    const created = !window
    if (!window) {
      window = { hits: [], id: newId(), limit, rejected: 0, windowMs }
      state.sliding.push(window)
    }
    window.limit = limit
    const hitId = newId()
    window.hits.push({ at: timestamp, cost, id: hitId })
    const nextAdmitted = admitted + cost
    const resetAt = assertTimestamp(window.hits[0]!.at + windowMs)
    save(state, created)
    return { allowed: true, refundToken: `${window.id}:${hitId}`, remaining: limit - nextAdmitted, resetAt, used: nextAdmitted + window.rejected }
  }

  return {
    alarm(): void {
      const state = live(now())
      if (state.fixed.length > 0 || state.sliding.length > 0) save(state, true)
      else store.clear()
    },
    consume(limit: number, windowMs: number, cost = 1, algorithm: RateLimitCounterAlgorithm = "fixed-window"): RateLimitDriverResult {
      return algorithm === "sliding-window"
        ? consumeSliding(limit, windowMs, cost)
        : consumeFixed(limit, windowMs, cost)
    },
    peek(windowMs: number, algorithm: RateLimitCounterAlgorithm = "fixed-window"): RateLimitDriverPeekResult & { admitted: number } {
      if (algorithm === "sliding-window") {
        const window = live(now()).sliding.find(candidate => candidate.windowMs === windowMs)
        if (!window) return { admitted: 0, resetAt: undefined, used: 0 }
        const admitted = slidingAdmitted(window)
        return { admitted, resetAt: window.hits[0]!.at + window.windowMs, used: admitted + window.rejected }
      }
      const window = live(now()).fixed.find(candidate => candidate.windowMs === windowMs)
      return window ? { admitted: window.admitted, resetAt: window.resetAt, used: fixedUsed(window) } : { admitted: 0, resetAt: undefined, used: 0 }
    },
    refund(windowMs: number, token: string, cost = 1, algorithm: RateLimitCounterAlgorithm = "fixed-window"): void {
      const state = live(now())
      if (algorithm === "sliding-window") {
        const separator = token.indexOf(":")
        if (separator <= 0) return
        const windowId = token.slice(0, separator)
        const hitId = token.slice(separator + 1)
        const index = state.sliding.findIndex(candidate => candidate.windowMs === windowMs && candidate.id === windowId)
        if (index === -1) return
        const window = state.sliding[index]!
        const hits = window.hits.filter(hit => hit.id !== hitId)
        if (hits.length === window.hits.length) return
        if (hits.length === 0) state.sliding.splice(index, 1)
        else window.hits = hits
        save(state, false)
        return
      }
      const window = state.fixed.find(candidate => candidate.windowMs === windowMs && candidate.id === token)
      if (!window || window.admitted === 0) return
      window.admitted = Math.max(0, window.admitted - cost)
      save(state, false)
    },
    reset(windowMs?: number, algorithm: RateLimitCounterAlgorithm = "fixed-window"): void {
      if (windowMs === undefined) {
        save({ fixed: [], sliding: [] }, false)
        return
      }
      const state = live(now())
      save(
        algorithm === "sliding-window"
          ? { fixed: state.fixed, sliding: state.sliding.filter(window => window.windowMs !== windowMs) }
          : { fixed: state.fixed.filter(window => window.windowMs !== windowMs), sliding: state.sliding },
        false,
      )
    },
    windows(): RateLimitCounterWindow[] {
      const state = live(now())
      return [
        ...state.fixed,
        ...state.sliding.map(window => ({
          admitted: slidingAdmitted(window),
          id: window.id,
          limit: window.limit,
          rejected: window.rejected,
          resetAt: window.hits[0]!.at + window.windowMs,
          windowMs: window.windowMs,
        })),
      ]
    },
  }
}

export type RateLimitCounter = ReturnType<typeof createRateLimitCounter>
