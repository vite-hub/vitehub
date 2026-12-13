import type { RateLimitDriver, RateLimitDriverInput, RateLimitDriverResult } from "../types.ts"
import { memoryRateLimitCapabilities } from "../capabilities.ts"
import { rateLimitAlgorithmsOf, retryAfterSeconds } from "../internal/algorithms.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

interface Hit {
  at: number
  cost: number
  id: number
}

interface MemoryEntry {
  count: number
  expiresAt: number
  hits: Hit[]
  id: number
  oldestHitAt: number
  resetAt: number
  tokens: number
  updatedAt: number
}

export interface MemoryRateLimitDriverOptions {
  maxEntries?: number
  now?: () => number
}

export interface MemoryRateLimitDriver extends RateLimitDriver {
  clear: () => void
  peek: NonNullable<RateLimitDriver["peek"]>
  refund: NonNullable<RateLimitDriver["refund"]>
  reset: NonNullable<RateLimitDriver["reset"]>
  size: () => number
}

const defaultMaxEntries = 100_000

function entryKey(input: RateLimitDriverInput): string {
  return JSON.stringify([input.algorithm, input.name ?? "default", input.windowMs, input.key])
}

function assertTimestamp(resetAt: number): number {
  if (!Number.isFinite(resetAt) || resetAt <= 0 || resetAt > 8.64e15) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0045({ message: "[vitehub] Memory Rate Limit window end must be a positive timestamp at most 8640000000000000 milliseconds." })
  }
  return resetAt
}

function replaceHits(entry: MemoryEntry, hits: Hit[]): void {
  entry.hits = hits
  entry.count = 0
  entry.oldestHitAt = Number.POSITIVE_INFINITY
  for (const hit of hits) {
    entry.count += hit.cost
    entry.oldestHitAt = Math.min(entry.oldestHitAt, hit.at)
  }
}

function expireHits(entry: MemoryEntry, cutoff: number): void {
  if (entry.oldestHitAt <= cutoff) replaceHits(entry, entry.hits.filter(hit => hit.at > cutoff))
}

function refillTokens(entry: MemoryEntry, input: RateLimitDriverInput, timestamp: number): void {
  entry.tokens = Math.min(input.limit, entry.tokens + (timestamp - entry.updatedAt) * input.limit / input.windowMs)
  entry.updatedAt = timestamp
}

function tokenResetAt(entry: MemoryEntry, input: RateLimitDriverInput, timestamp: number): number {
  return assertTimestamp(Math.ceil(timestamp + (input.limit - entry.tokens) * input.windowMs / input.limit))
}

export function memoryRateLimitDriver(options: MemoryRateLimitDriverOptions = {}): MemoryRateLimitDriver {
  const entries = new Map<string, MemoryEntry>()
  let nextExpiry = Number.POSITIVE_INFINITY
  const maxEntries = options.maxEntries ?? defaultMaxEntries
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0007({ message: "[vitehub] Memory Rate Limit driver maxEntries must be a positive integer." })
  }
  const now = options.now ?? Date.now
  let nextId = 0

  function prune(timestamp: number): void {
    if (timestamp < nextExpiry) return
    nextExpiry = Number.POSITIVE_INFINITY
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= timestamp) entries.delete(key)
      else nextExpiry = Math.min(nextExpiry, entry.expiresAt)
    }
  }

  function track(entry: MemoryEntry, input: RateLimitDriverInput): void {
    if (input.algorithm === "sliding-window") entry.expiresAt = entry.hits.length ? entry.hits.at(-1)!.at + input.windowMs : 0
    else entry.expiresAt = entry.resetAt
    nextExpiry = Math.min(nextExpiry, entry.expiresAt)
  }

  function create(input: RateLimitDriverInput, timestamp: number): MemoryEntry {
    nextId += 1
    const entry: MemoryEntry = { count: 0, expiresAt: 0, hits: [], id: nextId, oldestHitAt: Number.POSITIVE_INFINITY, resetAt: 0, tokens: input.limit, updatedAt: timestamp }
    if (input.algorithm === "fixed-window") entry.resetAt = assertTimestamp(Math.floor(timestamp / input.windowMs) * input.windowMs + input.windowMs)
    return entry
  }

  function consumeFixed(entry: MemoryEntry, input: RateLimitDriverInput, timestamp: number): RateLimitDriverResult {
    if (entry.count + input.cost > input.limit) {
      return { allowed: false, remaining: Math.max(0, input.limit - entry.count), resetAt: entry.resetAt, retryAfter: retryAfterSeconds(entry.resetAt - timestamp), used: entry.count }
    }
    entry.count += input.cost
    return { allowed: true, refundToken: String(entry.id), remaining: input.limit - entry.count, resetAt: entry.resetAt, used: entry.count }
  }

  function consumeSliding(entry: MemoryEntry, input: RateLimitDriverInput, timestamp: number): RateLimitDriverResult {
    expireHits(entry, timestamp - input.windowMs)
    const used = entry.count
    if (used + input.cost > input.limit) {
      let freed = 0
      let retryAt = timestamp + input.windowMs
      for (const hit of entry.hits) {
        freed += hit.cost
        if (used - freed + input.cost <= input.limit) {
          retryAt = hit.at + input.windowMs
          break
        }
      }
      entry.resetAt = assertTimestamp(entry.hits[0]!.at + input.windowMs)
      return { allowed: false, remaining: Math.max(0, input.limit - used), resetAt: entry.resetAt, retryAfter: retryAfterSeconds(retryAt - timestamp), used }
    }
    nextId += 1
    entry.hits.push({ at: timestamp, cost: input.cost, id: nextId })
    entry.count += input.cost
    entry.oldestHitAt = Math.min(entry.oldestHitAt, timestamp)
    entry.resetAt = assertTimestamp(entry.hits[0]!.at + input.windowMs)
    return { allowed: true, refundToken: `${entry.id}:${nextId}`, remaining: input.limit - entry.count, resetAt: entry.resetAt, used: entry.count }
  }

  function consumeBucket(entry: MemoryEntry, input: RateLimitDriverInput, timestamp: number): RateLimitDriverResult {
    refillTokens(entry, input, timestamp)
    if (entry.tokens < input.cost) {
      const wait = (input.cost - entry.tokens) * input.windowMs / input.limit
      entry.resetAt = tokenResetAt(entry, input, timestamp)
      return { allowed: false, remaining: Math.floor(entry.tokens), resetAt: entry.resetAt, retryAfter: retryAfterSeconds(wait), used: input.limit - Math.floor(entry.tokens) }
    }
    entry.tokens -= input.cost
    entry.resetAt = tokenResetAt(entry, input, timestamp)
    const remaining = Math.floor(entry.tokens)
    return { allowed: true, refundToken: String(entry.id), remaining, resetAt: entry.resetAt, used: input.limit - remaining }
  }

  function live(input: RateLimitDriverInput, timestamp: number): MemoryEntry | undefined {
    const entry = entries.get(entryKey(input))
    if (!entry) return undefined
    if (input.algorithm === "sliding-window") expireHits(entry, timestamp - input.windowMs)
    if (input.algorithm === "token-bucket") refillTokens(entry, input, timestamp)
    return entry.expiresAt > timestamp ? entry : undefined
  }

  return {
    flags: memoryRateLimitCapabilities,
    capabilities: {
      algorithms: rateLimitAlgorithmsOf(memoryRateLimitCapabilities),
      enforcement: "strict",
      rejectedAttempts: "not-counted",
      scope: "process",
    },
    clear() {
      entries.clear()
      nextExpiry = Number.POSITIVE_INFINITY
    },
    consume(input) {
      const timestamp = now()
      prune(timestamp)
      const key = entryKey(input)
      let entry = entries.get(key)
      if (!entry && entries.size >= maxEntries) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0008({ message: `[vitehub] Memory Rate Limit driver reached maxEntries (${maxEntries}) while active counters remain.` })
      }
      if (!entry || (input.algorithm === "fixed-window" && entry.resetAt <= timestamp)) entry = create(input, timestamp)
      const result = input.algorithm === "fixed-window"
        ? consumeFixed(entry, input, timestamp)
        : input.algorithm === "sliding-window"
          ? consumeSliding(entry, input, timestamp)
          : consumeBucket(entry, input, timestamp)
      entries.set(key, entry)
      track(entry, input)
      return [undefined, result]
    },
    peek(input) {
      const timestamp = now()
      prune(timestamp)
      const entry = live(input, timestamp)
      if (!entry) return [undefined, { used: 0 }]
      if (input.algorithm === "fixed-window") return [undefined, { resetAt: entry.resetAt, used: entry.count }]
      if (input.algorithm === "sliding-window") {
        const used = entry.count
        return [undefined, { remaining: Math.max(0, input.limit - used), resetAt: entry.hits[0]!.at + input.windowMs, used }]
      }
      const remaining = Math.floor(entry.tokens)
      return [undefined, { remaining, resetAt: tokenResetAt(entry, input, timestamp), used: input.limit - remaining }]
    },
    name: "memory",
    refund(input) {
      const entry = entries.get(entryKey(input))
      if (!entry) return [undefined, undefined]
      if (input.algorithm === "fixed-window" && String(entry.id) === input.token) entry.count = Math.max(0, entry.count - input.cost)
      if (input.algorithm === "token-bucket" && String(entry.id) === input.token) {
        refillTokens(entry, input, now())
        entry.tokens = Math.min(input.limit, entry.tokens + input.cost)
      }
      if (input.algorithm === "sliding-window") {
        const [entryId, hitId] = input.token.split(":")
        if (String(entry.id) === entryId) {
          replaceHits(entry, entry.hits.filter(hit => String(hit.id) !== hitId))
          track(entry, input)
        }
      }
      return [undefined, undefined]
    },
    reset(input) {
      entries.delete(entryKey(input))
      return [undefined, undefined]
    },
    size() {
      return entries.size
    },
  }
}
