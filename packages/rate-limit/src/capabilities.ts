import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

export { rateLimitAlgorithmsOf } from "./internal/algorithms.ts"

/**
 * What the driver of a Rate Limit can do. `limiter.capabilities` lists the algorithms of its driver, and a policy with
 * another `algorithm` fails when the Rate Limit starts with `RATE_LIMIT_ALGORITHM_UNSUPPORTED` and the reason.
 */
export type RateLimitCapabilities = {
  /** `consume({ cost })` counts a request of that size as one call. */
  readonly cost: boolean
  /** A call with a `cost` never passes `limit`. When it is `false`, a call can pass the limit by up to its cost. */
  readonly exactCost: boolean
  /** `algorithm: "fixed-window"` counts requests in windows that start at fixed times. */
  readonly "fixed-window": boolean
  /** `peek()` reads the counter of a key without consuming a token. */
  readonly peek: boolean
  /** `decision.refund()` gives back the request. */
  readonly refund: boolean
  /** `reset()` deletes the counter of a key. */
  readonly reset: boolean
  /** `algorithm: "sliding-window"` counts the requests of the last `window`. */
  readonly "sliding-window": boolean
  /** `algorithm: "token-bucket"` refills `limit` tokens over each `window`. */
  readonly "token-bucket": boolean
}

/** The memory driver counts in this process. */
export const memoryRateLimitCapabilities: RateLimitCapabilities = defineDriverCapabilities("memory", {
  cost: true,
  exactCost: true,
  "fixed-window": true,
  peek: true,
  refund: true,
  reset: true,
  "sliding-window": true,
  "token-bucket": true,
})

/** The `kv` driver counts in the KV store of the app. */
export const kvRateLimitCapabilities: RateLimitCapabilities = defineDriverCapabilities("kv", {
  cost: true,
  exactCost: true,
  "fixed-window": true,
  peek: true,
  refund: true,
  reset: true,
  "sliding-window": true,
  "token-bucket": false,
}, {
  "token-bucket": "KV has no atomic read and write of one value, only an atomic `increment`. A token bucket must read its tokens, refill them, and write them back in one step, so two requests could spend the same token. Use the `memory` driver for one process.",
})

/** The `durable-object` driver counts in one Durable Object for each key. */
export const durableObjectRateLimitCapabilities: RateLimitCapabilities = defineDriverCapabilities("durable-object", {
  cost: true,
  exactCost: true,
  "fixed-window": true,
  peek: true,
  refund: true,
  reset: true,
  "sliding-window": false,
  "token-bucket": false,
}, {
  "sliding-window": "The Durable Object driver keeps one fixed window for each window length. Use the `kv` driver to count a sliding window on Cloudflare.",
  "token-bucket": "The Durable Object driver keeps one fixed window for each window length. It does not keep a token count.",
})

/** The `cloudflare` driver counts in the Workers Rate Limiting binding, which has only `limit()`. */
export const cloudflareRateLimitCapabilities: RateLimitCapabilities = defineDriverCapabilities("cloudflare", {
  cost: true,
  exactCost: false,
  "fixed-window": true,
  peek: false,
  refund: false,
  reset: false,
  "sliding-window": false,
  "token-bucket": false,
}, {
  exactCost: "The Workers Rate Limiting binding adds the cost as the `delta` of `limit()`. A call can pass the limit by up to its cost.",
  peek: `The "cloudflare" Rate Limit driver cannot read a counter without consuming a token.`,
  refund: `The "cloudflare" Rate Limit driver cannot give back a request.`,
  reset: `The "cloudflare" Rate Limit driver cannot reset a counter.`,
  "sliding-window": "The Workers Rate Limiting binding counts its own windows of 10 or 60 seconds and has no sliding option.",
  "token-bucket": "The Workers Rate Limiting binding counts its own windows of 10 or 60 seconds and has no token bucket.",
})
