import { DurableObject } from "cloudflare:workers"

import { createCloudflareRateLimitCounter } from "../internal/cloudflare-counter.ts"

import type { RateLimitDriverResult } from "../types.ts"
import type { CloudflareCounterState } from "../internal/cloudflare-counter.ts"
import type { RateLimitCounter, RateLimitCounterAlgorithm, RateLimitCounterWindow } from "../internal/durable-object-counter.ts"

/**
 * Counts the fixed and sliding windows of one Rate Limit key. The Rate Limit build exports it from the Worker and binds
 * it as `VITEHUB_RATE_LIMIT`, with one instance for each Rate Limit name and key. It keeps its windows in SQLite and
 * creates each table on the first write. An alarm deletes the windows that ended, and deletes all storage when no window is live.
 */
export class ViteHubRateLimit extends DurableObject<Record<string, unknown>> {
  private readonly counter: RateLimitCounter

  constructor(ctx: CloudflareCounterState, env: Record<string, unknown>) {
    super(ctx, env)
    this.counter = createCloudflareRateLimitCounter(ctx)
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
