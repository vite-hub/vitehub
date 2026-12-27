import type { RateLimitDriver, RateLimitDriverInput, RateLimitDriverResult } from "../types.ts"
import { memoryRateLimitCapabilities } from "../capabilities.ts"
import { assertWindowTimestamp, rateLimitAlgorithmsOf, retryAfterSeconds, slidingWindowRetryAt } from "../internal/algorithms.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

interface Hit {
  at: number
  cost: number
  id: number
}

interface MemoryEntry {
  count: number
  expiresAt: number
  expiryIndex: number
  head: number
  hits: Hit[]
  hitsSorted: boolean
  id: number
  key: string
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
const compactMinHead = 64

function entryKey(input: RateLimitDriverInput): string {
  const name = input.name ?? "default"
  return `${input.algorithm}:${input.windowMs}:${name.length}:${name}:${input.key}`
}

const assertTimestamp = (resetAt: number) => assertWindowTimestamp(resetAt, "Memory")

function resetHits(entry: MemoryEntry): void {
  entry.hits.length = 0
  entry.head = 0
  entry.count = 0
  entry.oldestHitAt = Number.POSITIVE_INFINITY
  entry.hitsSorted = true
}

function recomputeOldest(entry: MemoryEntry): void {
  let oldest = Number.POSITIVE_INFINITY
  for (let i = entry.head; i < entry.hits.length; i++) {
    const at = entry.hits[i]!.at
    if (at < oldest) oldest = at
  }
  entry.oldestHitAt = oldest
}

function compactHits(entry: MemoryEntry): void {
  if (entry.head >= compactMinHead && entry.head * 2 >= entry.hits.length) {
    entry.hits = entry.hits.slice(entry.head)
    entry.head = 0
  }
}

function expireHits(entry: MemoryEntry, cutoff: number): void {
  if (entry.oldestHitAt > cutoff) return
  const hits = entry.hits
  if (entry.hitsSorted) {
    let head = entry.head
    while (head < hits.length && hits[head]!.at <= cutoff) {
      entry.count -= hits[head]!.cost
      head += 1
    }
    entry.head = head
    if (head === hits.length) {
      resetHits(entry)
      return
    }
    entry.oldestHitAt = hits[head]!.at
    compactHits(entry)
    return
  }
  const kept: Hit[] = []
  let count = 0
  let oldest = Number.POSITIVE_INFINITY
  let sorted = true
  for (let i = entry.head; i < hits.length; i++) {
    const hit = hits[i]!
    if (hit.at > cutoff) {
      if (kept.length > 0 && hit.at < kept[kept.length - 1]!.at) sorted = false
      kept.push(hit)
      count += hit.cost
      if (hit.at < oldest) oldest = hit.at
    }
  }
  entry.hits = kept
  entry.head = 0
  entry.count = count
  entry.oldestHitAt = oldest
  entry.hitsSorted = sorted
}

function removeHit(entry: MemoryEntry, targetId: number): void {
  const hits = entry.hits
  const last = hits.length - 1
  if (last < entry.head) return
  if (hits[last]!.id === targetId) {
    const removed = hits.pop()!
    entry.count -= removed.cost
    if (hits.length === entry.head) resetHits(entry)
    else if (!entry.hitsSorted && removed.at === entry.oldestHitAt) recomputeOldest(entry)
    return
  }
  for (let i = last - 1; i >= entry.head; i--) {
    if (hits[i]!.id !== targetId) continue
    const removed = hits[i]!
    entry.count -= removed.cost
    if (i === entry.head) {
      entry.head += 1
      if (entry.head === hits.length) resetHits(entry)
      else {
        if (entry.hitsSorted) entry.oldestHitAt = hits[entry.head]!.at
        else if (removed.at === entry.oldestHitAt) recomputeOldest(entry)
        compactHits(entry)
      }
    }
    else {
      hits.splice(i, 1)
      if (!entry.hitsSorted && removed.at === entry.oldestHitAt) recomputeOldest(entry)
    }
    return
  }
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
  const expiry: MemoryEntry[] = []
  const maxEntries = options.maxEntries ?? defaultMaxEntries
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0007({ message: "[vitehub] Memory Rate Limit driver maxEntries must be a positive integer." })
  }
  const now = options.now ?? Date.now
  let nextId = 0

  function place(index: number, entry: MemoryEntry): void {
    expiry[index] = entry
    entry.expiryIndex = index
  }

  function orderExpiry(index: number, entry: MemoryEntry): void {
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2)
      if (expiry[parent]!.expiresAt <= entry.expiresAt) break
      place(index, expiry[parent]!)
      index = parent
    }
    while (index * 2 + 1 < expiry.length) {
      let child = index * 2 + 1
      if (child + 1 < expiry.length && expiry[child + 1]!.expiresAt < expiry[child]!.expiresAt) child++
      if (entry.expiresAt <= expiry[child]!.expiresAt) break
      place(index, expiry[child]!)
      index = child
    }
    place(index, entry)
  }

  function remove(entry: MemoryEntry): void {
    entries.delete(entry.key)
    const last = expiry.pop()!
    if (last !== entry) orderExpiry(entry.expiryIndex, last)
  }

  function prune(timestamp: number): void {
    while (expiry.length && expiry[0]!.expiresAt <= timestamp) remove(expiry[0]!)
  }

  function track(entry: MemoryEntry, input: RateLimitDriverInput): void {
    const expiresAt = input.algorithm === "sliding-window"
      ? entry.hits.length > entry.head ? entry.hits[entry.hits.length - 1]!.at + input.windowMs : 0
      : entry.resetAt
    if (entry.expiresAt === expiresAt && entry.expiryIndex < expiry.length) return
    entry.expiresAt = expiresAt
    orderExpiry(entry.expiryIndex, entry)
  }

  function create(key: string, input: RateLimitDriverInput, timestamp: number): MemoryEntry {
    nextId += 1
    const entry: MemoryEntry = { count: 0, expiresAt: 0, expiryIndex: expiry.length, head: 0, hits: [], hitsSorted: true, id: nextId, key, oldestHitAt: Number.POSITIVE_INFINITY, resetAt: 0, tokens: input.limit, updatedAt: timestamp }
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
      const retryAt = slidingWindowRetryAt(entry.hits, used, input.cost, input.limit, input.windowMs, timestamp + input.windowMs, entry.head)
      entry.resetAt = assertTimestamp(entry.hits[entry.head]!.at + input.windowMs)
      return { allowed: false, remaining: Math.max(0, input.limit - used), resetAt: entry.resetAt, retryAfter: retryAfterSeconds(retryAt - timestamp), used }
    }
    nextId += 1
    if (entry.hits.length > entry.head && timestamp < entry.hits[entry.hits.length - 1]!.at) entry.hitsSorted = false
    entry.hits.push({ at: timestamp, cost: input.cost, id: nextId })
    entry.count += input.cost
    if (timestamp < entry.oldestHitAt) entry.oldestHitAt = timestamp
    entry.resetAt = assertTimestamp(entry.hits[entry.head]!.at + input.windowMs)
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
      expiry.length = 0
    },
    consume(input) {
      const timestamp = now()
      prune(timestamp)
      const key = entryKey(input)
      const existing = entries.get(key)
      if (!existing && entries.size >= maxEntries) {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0008({ message: `[vitehub] Memory Rate Limit driver reached maxEntries (${maxEntries}) while active counters remain.` })
      }
      const fresh = !existing || (input.algorithm === "fixed-window" && existing.resetAt <= timestamp)
      const entry = existing && !fresh ? existing : create(key, input, timestamp)
      const result = input.algorithm === "fixed-window"
        ? consumeFixed(entry, input, timestamp)
        : input.algorithm === "sliding-window"
          ? consumeSliding(entry, input, timestamp)
          : consumeBucket(entry, input, timestamp)
      if (fresh) entries.set(key, entry)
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
        return [undefined, { remaining: Math.max(0, input.limit - used), resetAt: entry.hits[entry.head]!.at + input.windowMs, used }]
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
          if (hitId !== undefined && /^\d+$/.test(hitId)) removeHit(entry, Number(hitId))
          track(entry, input)
        }
      }
      return [undefined, undefined]
    },
    reset(input) {
      const entry = entries.get(entryKey(input))
      if (entry) remove(entry)
      return [undefined, undefined]
    },
    size() {
      return entries.size
    },
  }
}
