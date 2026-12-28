import { assertWindowTimestamp, retryAfterSeconds, slidingWindowRetryAt } from "./algorithms.ts"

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

/** Incremental changes emitted by a single counter operation. */
export interface RateLimitCounterDelta {
  addSlidingHits?: Array<{ hit: RateLimitCounterHit, windowMs: number }>
  deleteAllFixed?: boolean
  deleteAllSliding?: boolean
  deleteFixed?: number[]
  deleteSliding?: number[]
  pruneSlidingBefore?: Array<{ maxAt: number, windowMs: number }>
  putFixed?: RateLimitCounterWindow[]
  putSlidingMeta?: Array<Omit<RateLimitCounterSlidingWindow, "hits">>
  removeSlidingHits?: Array<{ hit: RateLimitCounterHit, windowMs: number }>
}

/** The state of one Durable Object. Each call reads and writes it synchronously, so two calls cannot interleave. */
export interface RateLimitCounterStore {
  /** Applies an incremental mutation directly when supported, avoiding full state snapshots. */
  apply?: (delta: RateLimitCounterDelta) => void
  /** Deletes all state of the Durable Object, so an idle key keeps no storage. */
  clear: () => void
  read: () => RateLimitCounterState
  /** Runs `alarm()` of the Durable Object at `time`. */
  setAlarm: (time: number) => void
  write?: (state: RateLimitCounterState) => void
}

export interface RateLimitCounterOptions {
  newId?: () => string
  now?: () => number
}

interface LiveSlidingWindow {
  admitted: number
  head: number
  hits: RateLimitCounterHit[]
  id: string
  limit: number
  rejected: number
  windowMs: number
}

/** The id of the Durable Object that counts one key of one Rate Limit. */
export function rateLimitDurableObjectName(namespace: string | undefined, name: string | undefined, key: string): string {
  return JSON.stringify([namespace ?? "", name ?? "default", key])
}

const assertTimestamp = (resetAt: number) => assertWindowTimestamp(resetAt, "Durable Object")

function windowEnd(timestamp: number, windowMs: number): number {
  return assertTimestamp(Math.floor(timestamp / windowMs) * windowMs + windowMs)
}

function fixedUsed(window: RateLimitCounterWindow): number {
  return window.admitted + window.rejected
}

function slidingExpiry(window: LiveSlidingWindow): number {
  return window.hits[window.hits.length - 1]!.at + window.windowMs
}

function toLiveSliding(window: RateLimitCounterSlidingWindow): LiveSlidingWindow {
  let sorted = true
  let admitted = 0
  for (let index = 0; index < window.hits.length; index++) {
    const hit = window.hits[index]!
    admitted += hit.cost
    if (index > 0 && hit.at < window.hits[index - 1]!.at) sorted = false
  }
  const hits = sorted ? [...window.hits] : [...window.hits].sort((left, right) => left.at - right.at)
  return {
    admitted,
    head: 0,
    hits,
    id: window.id,
    limit: window.limit,
    rejected: window.rejected,
    windowMs: window.windowMs,
  }
}

function liveSlidingBounds(window: LiveSlidingWindow, timestamp: number): { admitted: number, start: number } {
  const cutoff = timestamp - window.windowMs
  let start = window.head
  let admitted = window.admitted
  while (start < window.hits.length && window.hits[start]!.at <= cutoff) {
    admitted -= window.hits[start]!.cost
    start++
  }
  return { admitted, start }
}

function insertSlidingHit(window: LiveSlidingWindow, hit: RateLimitCounterHit): void {
  const length = window.hits.length
  if (window.head === length || hit.at >= window.hits[length - 1]!.at) {
    window.hits.push(hit)
  }
  else {
    let low = window.head
    let high = length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (window.hits[mid]!.at <= hit.at) low = mid + 1
      else high = mid
    }
    window.hits.splice(low, 0, hit)
  }
  window.admitted += hit.cost
}

function slidingMeta(window: LiveSlidingWindow): Omit<RateLimitCounterSlidingWindow, "hits"> {
  return { id: window.id, limit: window.limit, rejected: window.rejected, windowMs: window.windowMs }
}

/**
 * Fixed-window and sliding-window counters of one key, one window for each algorithm and window length.
 * A rejected request counts in `used` but does not hold a slot, and a refund gives back a slot only in the window that admitted the request.
 */
export function createRateLimitCounter(store: RateLimitCounterStore, options: RateLimitCounterOptions = {}) {
  const now = options.now ?? Date.now
  const newId = options.newId ?? (() => crypto.randomUUID())

  let loaded = false
  const fixed = new Map<number, RateLimitCounterWindow>()
  const sliding = new Map<number, LiveSlidingWindow>()

  function ensureLoaded(): void {
    if (loaded) return
    const state = store.read()
    fixed.clear()
    sliding.clear()
    for (const window of state.fixed) fixed.set(window.windowMs, { ...window })
    for (const window of state.sliding) {
      if (window.hits.length > 0) sliding.set(window.windowMs, toLiveSliding(window))
    }
    loaded = true
  }

  function pruneLive(timestamp: number, delta: RateLimitCounterDelta): void {
    for (const [windowMs, window] of fixed) {
      if (window.resetAt <= timestamp) {
        fixed.delete(windowMs)
        ;(delta.deleteFixed ??= []).push(windowMs)
      }
    }
    for (const [windowMs, window] of sliding) {
      const cutoff = timestamp - window.windowMs
      let maxExpiredAt = Number.NEGATIVE_INFINITY
      let expired = false
      while (window.head < window.hits.length && window.hits[window.head]!.at <= cutoff) {
        const hit = window.hits[window.head]!
        window.admitted -= hit.cost
        if (hit.at > maxExpiredAt) maxExpiredAt = hit.at
        window.head++
        expired = true
      }
      if (window.head >= window.hits.length) {
        sliding.delete(windowMs)
        ;(delta.deleteSliding ??= []).push(windowMs)
      }
      else if (expired) {
        ;(delta.pruneSlidingBefore ??= []).push({ maxAt: maxExpiredAt, windowMs })
        if (window.head >= 64 && window.head * 2 >= window.hits.length) {
          window.hits = window.hits.slice(window.head)
          window.head = 0
        }
      }
    }
  }

  function snapshot(): RateLimitCounterState {
    const fixedList: RateLimitCounterWindow[] = []
    for (const window of fixed.values()) fixedList.push({ ...window })
    const slidingList: RateLimitCounterSlidingWindow[] = []
    for (const window of sliding.values()) {
      slidingList.push({
        hits: window.head === 0 ? [...window.hits] : window.hits.slice(window.head),
        id: window.id,
        limit: window.limit,
        rejected: window.rejected,
        windowMs: window.windowMs,
      })
    }
    return { fixed: fixedList, sliding: slidingList }
  }

  function save(delta: RateLimitCounterDelta, alarm: boolean): void {
    try {
      if (store.apply) store.apply(delta)
      else store.write?.(snapshot())
    }
    catch (error) {
      loaded = false
      fixed.clear()
      sliding.clear()
      throw error
    }
    if (!alarm) return
    let nextExpiry = Number.POSITIVE_INFINITY
    for (const window of fixed.values()) {
      if (window.resetAt < nextExpiry) nextExpiry = window.resetAt
    }
    for (const window of sliding.values()) {
      const expiry = slidingExpiry(window)
      if (expiry < nextExpiry) nextExpiry = expiry
    }
    if (nextExpiry < Number.POSITIVE_INFINITY) store.setAlarm(nextExpiry)
  }

  function consumeFixed(limit: number, windowMs: number, cost: number): RateLimitDriverResult {
    const timestamp = now()
    const resetAt = windowEnd(timestamp, windowMs)
    ensureLoaded()
    const delta: RateLimitCounterDelta = {}
    pruneLive(timestamp, delta)
    let window = fixed.get(windowMs)
    const created = !window
    if (!window) {
      window = { admitted: 0, id: newId(), limit, rejected: 0, resetAt, windowMs }
      fixed.set(windowMs, window)
    }
    window.limit = limit
    if (window.admitted + cost > limit) {
      window.rejected += cost
      ;(delta.putFixed ??= []).push({ ...window })
      save(delta, created)
      return { allowed: false, remaining: Math.max(0, limit - window.admitted), resetAt, retryAfter: retryAfterSeconds(resetAt - timestamp), used: fixedUsed(window) }
    }
    window.admitted += cost
    ;(delta.putFixed ??= []).push({ ...window })
    save(delta, created)
    return { allowed: true, refundToken: window.id, remaining: limit - window.admitted, resetAt, used: fixedUsed(window) }
  }

  function consumeSliding(limit: number, windowMs: number, cost: number): RateLimitDriverResult {
    const timestamp = now()
    const expiresAt = assertTimestamp(timestamp + windowMs)
    ensureLoaded()
    const existing = sliding.get(windowMs)
    const existingLive = existing ? liveSlidingBounds(existing, timestamp) : undefined
    if ((!existingLive || existingLive.start === existing!.hits.length) && cost > limit) {
      return { allowed: false, remaining: Math.max(0, limit), resetAt: expiresAt, retryAfter: retryAfterSeconds(windowMs), used: cost }
    }
    const delta: RateLimitCounterDelta = {}
    pruneLive(timestamp, delta)
    let window = sliding.get(windowMs)
    const admitted = window ? window.admitted : 0
    if (admitted + cost > limit) {
      if (!window) {
        return { allowed: false, remaining: Math.max(0, limit - admitted), resetAt: expiresAt, retryAfter: retryAfterSeconds(windowMs), used: cost }
      }
      window.limit = limit
      window.rejected += cost
      const retryAt = slidingWindowRetryAt(window.hits, admitted, cost, limit, windowMs, expiresAt, window.head)
      const resetAt = assertTimestamp(window.hits[window.head]!.at + windowMs)
      ;(delta.putSlidingMeta ??= []).push(slidingMeta(window))
      save(delta, false)
      return { allowed: false, remaining: Math.max(0, limit - admitted), resetAt, retryAfter: retryAfterSeconds(retryAt - timestamp), used: admitted + window.rejected }
    }
    const created = !window
    let metaChanged = created
    if (!window) {
      window = { admitted: 0, head: 0, hits: [], id: newId(), limit, rejected: 0, windowMs }
      sliding.set(windowMs, window)
    }
    else if (window.limit !== limit) {
      window.limit = limit
      metaChanged = true
    }
    const hit: RateLimitCounterHit = { at: timestamp, cost, id: newId() }
    insertSlidingHit(window, hit)
    const resetAt = assertTimestamp(window.hits[window.head]!.at + windowMs)
    if (metaChanged) (delta.putSlidingMeta ??= []).push(slidingMeta(window))
    ;(delta.addSlidingHits ??= []).push({ hit, windowMs })
    save(delta, created)
    return { allowed: true, refundToken: `${window.id}:${hit.id}`, remaining: limit - window.admitted, resetAt, used: window.admitted + window.rejected }
  }

  return {
    alarm(): void {
      ensureLoaded()
      const delta: RateLimitCounterDelta = {}
      pruneLive(now(), delta)
      if (fixed.size > 0 || sliding.size > 0) save(delta, true)
      else {
        fixed.clear()
        sliding.clear()
        store.clear()
      }
    },
    consume(limit: number, windowMs: number, cost = 1, algorithm: RateLimitCounterAlgorithm = "fixed-window"): RateLimitDriverResult {
      return algorithm === "sliding-window"
        ? consumeSliding(limit, windowMs, cost)
        : consumeFixed(limit, windowMs, cost)
    },
    peek(windowMs: number, algorithm: RateLimitCounterAlgorithm = "fixed-window"): RateLimitDriverPeekResult & { admitted: number } {
      ensureLoaded()
      const timestamp = now()
      if (algorithm === "sliding-window") {
        const window = sliding.get(windowMs)
        if (!window) return { admitted: 0, resetAt: undefined, used: 0 }
        const { admitted, start } = liveSlidingBounds(window, timestamp)
        if (start >= window.hits.length) return { admitted: 0, resetAt: undefined, used: 0 }
        return { admitted, resetAt: window.hits[start]!.at + window.windowMs, used: admitted + window.rejected }
      }
      const window = fixed.get(windowMs)
      return window && window.resetAt > timestamp
        ? { admitted: window.admitted, resetAt: window.resetAt, used: fixedUsed(window) }
        : { admitted: 0, resetAt: undefined, used: 0 }
    },
    refund(windowMs: number, token: string, cost = 1, algorithm: RateLimitCounterAlgorithm = "fixed-window"): void {
      ensureLoaded()
      const timestamp = now()
      if (algorithm === "sliding-window") {
        const separator = token.indexOf(":")
        if (separator <= 0) return
        const windowId = token.slice(0, separator)
        const hitId = token.slice(separator + 1)
        const window = sliding.get(windowMs)
        if (!window || window.id !== windowId) return
        const { start } = liveSlidingBounds(window, timestamp)
        let found: RateLimitCounterHit | undefined
        for (let index = window.hits.length - 1; index >= start; index--) {
          if (window.hits[index]!.id === hitId) {
            found = window.hits[index]
            break
          }
        }
        if (!found) return
        const delta: RateLimitCounterDelta = {}
        pruneLive(timestamp, delta)
        const lastIndex = window.hits.length - 1
        if (window.hits[lastIndex]!.id === hitId) {
          window.hits.pop()
        }
        else if (window.hits[window.head]!.id === hitId) {
          window.head++
        }
        else {
          let hitIndex = -1
          for (let index = lastIndex - 1; index > window.head; index--) {
            if (window.hits[index] === found) {
              hitIndex = index
              break
            }
          }
          if (hitIndex === -1) return
          window.hits.splice(hitIndex, 1)
        }
        window.admitted -= found.cost
        if (window.head >= window.hits.length) {
          sliding.delete(windowMs)
          if (delta.pruneSlidingBefore) {
            delta.pruneSlidingBefore = delta.pruneSlidingBefore.filter(entry => entry.windowMs !== windowMs)
          }
          ;(delta.deleteSliding ??= []).push(windowMs)
        }
        else {
          if (window.head >= 64 && window.head * 2 >= window.hits.length) {
            window.hits = window.hits.slice(window.head)
            window.head = 0
          }
          ;(delta.removeSlidingHits ??= []).push({ hit: found, windowMs })
        }
        save(delta, false)
        return
      }
      const window = fixed.get(windowMs)
      if (!window || window.id !== token || window.resetAt <= timestamp || window.admitted === 0) return
      const delta: RateLimitCounterDelta = {}
      pruneLive(timestamp, delta)
      window.admitted = Math.max(0, window.admitted - cost)
      ;(delta.putFixed ??= []).push({ ...window })
      save(delta, false)
    },
    reset(windowMs?: number, algorithm: RateLimitCounterAlgorithm = "fixed-window"): void {
      if (windowMs === undefined) {
        fixed.clear()
        sliding.clear()
        loaded = true
        save({ deleteAllFixed: true, deleteAllSliding: true }, false)
        return
      }
      ensureLoaded()
      const delta: RateLimitCounterDelta = {}
      pruneLive(now(), delta)
      if (algorithm === "sliding-window") {
        if (sliding.delete(windowMs)) {
          if (delta.pruneSlidingBefore) {
            delta.pruneSlidingBefore = delta.pruneSlidingBefore.filter(entry => entry.windowMs !== windowMs)
          }
          ;(delta.deleteSliding ??= []).push(windowMs)
        }
      }
      else if (fixed.delete(windowMs)) {
        ;(delta.deleteFixed ??= []).push(windowMs)
      }
      save(delta, false)
    },
    windows(): RateLimitCounterWindow[] {
      ensureLoaded()
      const timestamp = now()
      const result: RateLimitCounterWindow[] = []
      for (const window of fixed.values()) {
        if (window.resetAt > timestamp) result.push({ ...window })
      }
      for (const window of sliding.values()) {
        const { admitted, start } = liveSlidingBounds(window, timestamp)
        if (start >= window.hits.length) continue
        result.push({
          admitted,
          id: window.id,
          limit: window.limit,
          rejected: window.rejected,
          resetAt: window.hits[start]!.at + window.windowMs,
          windowMs: window.windowMs,
        })
      }
      return result
    },
  }
}

export type RateLimitCounter = ReturnType<typeof createRateLimitCounter>
