import { toResultError } from "@vite-hub/runtime"

import { durableObjectRateLimitCapabilities } from "../capabilities.ts"
import { rateLimitAlgorithmsOf } from "../internal/algorithms.ts"
import { rateLimitDurableObjectName } from "../internal/durable-object-counter.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

import type { Result } from "@vite-hub/runtime"
import type { RateLimitCounterAlgorithm, RateLimitCounterWindow } from "../internal/durable-object-counter.ts"
import type { RateLimitDriver, RateLimitDriverInput, RateLimitDriverPeekResult, RateLimitDriverResult } from "../types.ts"

export { rateLimitDurableObjectBinding } from "../internal/durable-object-counter.ts"
export type { RateLimitCounterAlgorithm, RateLimitCounterWindow } from "../internal/durable-object-counter.ts"

type MaybePromise<T> = Promise<T> | T

/** The RPC methods of the `ViteHubRateLimit` Durable Object. */
export interface RateLimitDurableObjectStub {
  consume: (limit: number, windowMs: number, cost?: number, algorithm?: RateLimitCounterAlgorithm) => MaybePromise<RateLimitDriverResult>
  peek: (windowMs: number, algorithm?: RateLimitCounterAlgorithm) => MaybePromise<RateLimitDriverPeekResult & { admitted: number }>
  refund: (windowMs: number, token: string, cost?: number, algorithm?: RateLimitCounterAlgorithm) => MaybePromise<void>
  /** Deletes the window of `windowMs`, or every window of the key without it. */
  reset: (windowMs?: number, algorithm?: RateLimitCounterAlgorithm) => MaybePromise<void>
  windows: () => MaybePromise<RateLimitCounterWindow[]>
}

/** The `VITEHUB_RATE_LIMIT` Durable Object namespace binding from the Worker `env`. */
export interface RateLimitDurableObjectNamespace {
  get: (id: never) => RateLimitDurableObjectStub
  idFromName: (name: string) => unknown
}

export interface DurableObjectRateLimitDriverOptions {
  binding: RateLimitDurableObjectNamespace
  /** Prefix of the Durable Object names, to keep apart the counters of two apps that share one Worker. */
  namespace?: string
}

export interface DurableObjectRateLimitDriver extends RateLimitDriver {
  peek: NonNullable<RateLimitDriver["peek"]>
  refund: NonNullable<RateLimitDriver["refund"]>
  reset: NonNullable<RateLimitDriver["reset"]>
}

export function isRateLimitDurableObjectNamespace(value: unknown): value is RateLimitDurableObjectNamespace {
  return typeof value === "object" && value !== null
    && typeof Reflect.get(value, "get") === "function"
    && typeof Reflect.get(value, "idFromName") === "function"
}

/** The Durable Object that counts one key of one Rate Limit. */
export function rateLimitDurableObject(binding: RateLimitDurableObjectNamespace, namespace: string | undefined, name: string | undefined, key: string): RateLimitDurableObjectStub {
  // SAFETY: idFromName() returns the id type that get() takes.
  return binding.get(binding.idFromName(rateLimitDurableObjectName(namespace, name, key)) as never)
}

async function call<T>(run: () => MaybePromise<T>): Promise<Result<T>> {
  try {
    return [undefined, await run()]
  }
  catch (cause) {
    return [toResultError(rateLimitErrorDiagnostics.RATE_LIMIT_DURABLE_OBJECT_FAILED({ cause })), undefined]
  }
}

function counterAlgorithm(input: RateLimitDriverInput): RateLimitCounterAlgorithm {
  return input.algorithm === "sliding-window" ? "sliding-window" : "fixed-window"
}

/**
 * Counts fixed and sliding windows in one Durable Object for each Rate Limit name and key. Each check is one Durable
 * Object request. The object handles one request at a time, so every Worker isolate and location shares one exact
 * counter. Rejected requests count in `used` but do not hold a slot, as with the `kv` driver.
 */
export function durableObjectRateLimitDriver(options: DurableObjectRateLimitDriverOptions): DurableObjectRateLimitDriver {
  if (!isRateLimitDurableObjectNamespace(options?.binding)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_DURABLE_OBJECT_BINDING_INVALID()
  }
  const counter = (input: RateLimitDriverInput) => rateLimitDurableObject(options.binding, options.namespace, input.name, input.key)
  return {
    flags: durableObjectRateLimitCapabilities,
    capabilities: {
      algorithms: rateLimitAlgorithmsOf(durableObjectRateLimitCapabilities),
      enforcement: "strict",
      rejectedAttempts: "counted",
      scope: "global",
    },
    consume: async input => await call(() => counter(input).consume(input.limit, input.windowMs, input.cost, counterAlgorithm(input))),
    name: "durable-object",
    peek: async input => await call(async () => {
      const { admitted, ...state } = await counter(input).peek(input.windowMs, counterAlgorithm(input))
      return { ...state, remaining: Math.max(0, input.limit - admitted) }
    }),
    refund: async input => await call(() => counter(input).refund(input.windowMs, input.token, input.cost, counterAlgorithm(input))),
    reset: async input => await call(() => counter(input).reset(input.windowMs, counterAlgorithm(input))),
  }
}
