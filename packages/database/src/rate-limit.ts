import { lookupDrizzleDatabase as lookup } from "./idempotency.ts"
import { createDatabaseRateLimit } from "./runtime/rate-limit.ts"

import type { DatabaseRateLimit } from "./runtime/rate-limit.ts"

const counters = new WeakMap<object, DatabaseRateLimit>()

export interface UseDatabaseRateLimitOptions {
  /** The Database that keeps the counts. Default: the default or only Database. */
  database?: string
}

/**
 * A request counter that every instance of the app shares, because it counts in the table `vitehub_rate_limit` of a
 * Database, which the first call creates. Use it where Rate Limit has no shared store, such as Cloudflare Workers, where
 * each isolate has its own memory. It has the shape of `checkRateLimit()` from Rate Limit, so `[error, decision]` tells
 * if the request is `allowed` and, when it is not, `retryAfter` in seconds. Each call looks the Database up, so a
 * binding that exists only inside a request works. If lookup or counting fails, the result contains the error and no
 * decision.
 *
 * @example
 * const checkRate = useDatabaseRateLimit()
 * const [, decision] = await checkRate(request, 'signup', { key: address, limit: 5, window: '1m' })
 * if (decision && !decision.allowed) return new Response('Slow down', { status: 429 })
 */
export function useDatabaseRateLimit(options: UseDatabaseRateLimitOptions = {}): DatabaseRateLimit {
  return async (request, name, input) => {
    try {
      const { db } = lookup(options.database)
      let counter = counters.get(db)
      if (!counter) {
        counter = createDatabaseRateLimit(db)
        counters.set(db, counter)
      }
      return await counter(request, name, input)
    }
    catch (error) {
      return [error, undefined]
    }
  }
}
