import type { KVPageOptions, KVDriverPage } from "../types.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"

export const redisIncrementScript = `
local existed = redis.call('EXISTS', KEYS[1])
local current = redis.call('GET', KEYS[1])
local step = tonumber(ARGV[1])
if current then
  local number = tonumber(current)
  if not number or number ~= math.floor(number) then
    return redis.error_reply('Atomic KV increment needs a stored integer.')
  end
  if math.abs(number + step) > 9007199254740991 then
    return redis.error_reply('Atomic KV increment exceeds the JavaScript safe integer range.')
  end
end
local value = redis.call('INCRBY', KEYS[1], ARGV[1])
if existed == 0 and ARGV[2] ~= '' then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return value
`

/** Deletes the key only when it holds ARGV[1]. Redis runs a script as one step. */
export const redisDeleteIfEqualsScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

/** Whole seconds for `EXPIRE` and `SET EX`. */
export function redisTTLSeconds(ttl: number): number {
  if (!Number.isFinite(ttl) || ttl <= 0) throw kvErrorDiagnostics.KV_INVALID_TTL()
  const seconds = Math.ceil(ttl)
  if (!Number.isSafeInteger(seconds)) throw kvErrorDiagnostics.KV_INVALID_TTL()
  return seconds
}

/** The expiry of a key in milliseconds since the epoch from its `PTTL`: `undefined` when the key is missing, `null` when it does not expire. */
export function redisExpiry(pttl: number, now = Date.now()): number | null | undefined {
  if (pttl === -2) return undefined
  return pttl === -1 ? null : now + pttl
}

export function redisIncrementResult(value: unknown): number {
  const counter = Number(value)
  if (!Number.isSafeInteger(counter)) throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: "The counter exceeds the JavaScript safe integer range." })
  return counter
}

export function escapeRedisGlob(value: string): string {
  return value.replaceAll(/([*?[\\\]])/g, "\\$1")
}

interface PortableCursor {
  cursor: string
  keys: string[]
}

const maximumScanCount = 10_000

function decodePortableCursor(cursor: string): PortableCursor {
  try {
    const value: unknown = JSON.parse(decodeURIComponent(cursor))
    if (typeof value === "object" && value !== null) {
      const scan: unknown = Reflect.get(value, "cursor")
      const keys: unknown = Reflect.get(value, "keys")
      if (typeof scan === "string" && /^\d+$/.test(scan) && Array.isArray(keys) && keys.every(key => typeof key === "string")) {
        return { cursor: scan, keys }
      }
    }
  }
  catch {
    // Malformed cursor payloads fall through to the invalid cursor error below.
  }
  throw kvErrorDiagnostics.KV_INVALID_CURSOR({ problem: "invalid" })
}

function encodePortableCursor(cursor: PortableCursor): string {
  return encodeURIComponent(JSON.stringify(cursor))
}

/**
 * `listKeys()` over Redis `SCAN` with a cursor that holds all its state, so another server process can read the next
 * page. Overflow keys travel with the next SCAN cursor, preserving SCAN's full-iteration guarantee even when earlier
 * pages are deleted. A page holds `limit` keys unless the listing ends, although SCAN can return fewer keys per call. Like SCAN itself, a key that changes during the listing can be missed or repeated.
 */
export function createPortableRedisKeyLister(provider: string, scan: (cursor: string, match: string, count: number) => Promise<[string, string[]]>) {
  return async function listKeys({ cursor, limit, prefix = "" }: KVPageOptions): Promise<KVDriverPage> {
    const state = cursor ? decodePortableCursor(cursor) : undefined
    let next = state?.cursor ?? "0"
    const seen = new Set<string>(state?.keys)
    const batch = [...seen]
    if (!state || (batch.length < limit && next !== "0")) {
      const added = new Set<string>()
      let scanCount = Math.min(Math.max(limit, prefix ? 1000 : 100), maximumScanCount)
      do {
        const before = seen.size
        const [position, keys] = await scan(next, `${escapeRedisGlob(prefix)}*`, scanCount)
        if (position === next && position !== "0") {
          throw kvErrorDiagnostics.KV_PROVIDER_INVALID_RESPONSE({ problem: `${provider} scan returned a repeated pagination cursor.` })
        }
        next = position
        for (const key of keys) {
          if (!seen.has(key)) {
            seen.add(key)
            added.add(key)
          }
        }
        if (seen.size < limit && next !== "0" && seen.size - before < limit) {
          scanCount = Math.min(scanCount * 2, maximumScanCount)
        }
      } while (seen.size < limit && next !== "0")
      for (const key of [...added].sort()) {
        batch.push(key)
      }
    }
    const keys = batch.slice(0, limit)
    const overflow = batch.slice(limit)
    if (overflow.length === 0 && next === "0") return { keys }
    return { keys, cursor: encodePortableCursor({ cursor: next, keys: overflow }) }
  }
}
