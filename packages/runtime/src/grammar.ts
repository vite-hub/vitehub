import { parseDuration } from "./duration.ts"
import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"

import type { Duration } from "./duration.ts"

/** How the wait between retries grows. `constant` keeps `delay`, `linear` waits `delay * retry`, `exponential` doubles it after each retry. */
export type RetryBackoff = "constant" | "linear" | "exponential"

/** When a failed attempt runs again. The defaults are `{ limit: 3, delay: "10 seconds", backoff: "exponential" }`, with no `maxDelay`. */
export interface Retries {
  backoff?: RetryBackoff
  /** How long to wait before the first retry, such as `"30s"`. */
  delay?: Duration
  /** How many times to run again after the first attempt fails. `0` runs it once. */
  limit?: number
  /** The longest wait between two attempts, such as `"5m"`. */
  maxDelay?: Duration
}

/** {@link Retries} after {@link normalizeRetries} checked them and filled in the defaults. Lengths are milliseconds. */
export interface ResolvedRetries {
  backoff: RetryBackoff
  delayMs: number
  limit: number
  maxDelayMs?: number
}

/** The defaults of {@link Retries} on every primitive. */
export const defaultRetries: Readonly<Required<Omit<Retries, "maxDelay">>> = Object.freeze({
  backoff: "exponential",
  delay: "10 seconds",
  limit: 3,
})

/** The backoff names of {@link RetryBackoff}. */
export const retryBackoffs: readonly RetryBackoff[] = Object.freeze(["constant", "linear", "exponential"])

const retryKeys: ReadonlySet<string> = new Set(["backoff", "delay", "limit", "maxDelay"])

function isRetryBackoff(value: unknown): value is RetryBackoff {
  return typeof value === "string" && (retryBackoffs as readonly string[]).includes(value)
}

function describe(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : typeof value === "object" && value !== null ? "an object" : String(value)
}

/**
 * Checks {@link Retries} and fills in the defaults. `option` names the option in the error, `"retries"` by default.
 * A value that is not valid throws `RUNTIME_RETRIES_INVALID`, or `RUNTIME_DURATION_INVALID` for `delay` and `maxDelay`.
 * Retries are Definition options, so call it when the Definition loads.
 *
 * ```ts
 * normalizeRetries({ limit: 5, delay: "30s" }) // { backoff: "exponential", delayMs: 30000, limit: 5 }
 * ```
 */
export function normalizeRetries(retries: Retries | undefined, option = "retries"): ResolvedRetries {
  if (retries === undefined) return { backoff: defaultRetries.backoff, delayMs: parseDuration(defaultRetries.delay), limit: defaultRetries.limit }
  const invalid = (key: string, value: unknown) => runtimeErrorDiagnostics.RUNTIME_RETRIES_INVALID({ option: key ? `${option}.${key}` : option, value: describe(value) })
  if (typeof retries !== "object" || retries === null || Array.isArray(retries)) throw invalid("", retries)
  const unknownKey = Object.keys(retries).find(key => !retryKeys.has(key))
  if (unknownKey !== undefined) throw invalid(unknownKey, Reflect.get(retries, unknownKey))
  const { backoff = defaultRetries.backoff, delay = defaultRetries.delay, limit = defaultRetries.limit, maxDelay } = retries
  if (!Number.isSafeInteger(limit) || limit < 0) throw invalid("limit", limit)
  if (!isRetryBackoff(backoff)) throw invalid("backoff", backoff)
  const delayMs = parseDuration(delay, `${option}.delay`)
  if (maxDelay === undefined) return { backoff, delayMs, limit }
  return { backoff, delayMs, limit, maxDelayMs: parseDuration(maxDelay, `${option}.maxDelay`) }
}

/** The wait in milliseconds before retry number `retry`, from 1 for the first retry. `maxDelayMs` caps it. */
export function retryDelayMs(retries: ResolvedRetries, retry: number): number {
  const delay = retries.backoff === "constant"
    ? retries.delayMs
    : retries.backoff === "linear" ? retries.delayMs * retry : retries.delayMs * 2 ** (retry - 1)
  return retries.maxDelayMs === undefined ? delay : Math.min(delay, retries.maxDelayMs)
}

/** One page of a list. `cursor` reads the next page. It is `null` on the last page. */
export interface Page<T> {
  items: T[]
  cursor: string | null
}

/** The options of a list call. */
export interface PageOptions {
  /** The `cursor` of the previous page. Without it, the list starts at the first page. */
  cursor?: string
  /** The most items in one page, a whole number of 1 or more. Each primitive sets its default and its maximum. */
  limit?: number
}

/** The rule of an ID that a developer chooses, such as a run ID: 1 to 100 letters, digits, `_` or `-`, and not `-` first. */
export const idPattern: RegExp = /^\w[\w-]{0,99}$/

/** The text of {@link idPattern} for an error message. */
export const idRule = "1 to 100 letters, digits, `_` or `-`, and the first character is not `-`"

/** `true` when `value` is a string that follows {@link idPattern}. */
export function isValidId(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value)
}

/**
 * The status of a run, a job or a task on every primitive. `waiting`: it sleeps or waits for an event. `paused`: a
 * call stopped it. `completed`, `failed` and `cancelled` are final.
 */
export type RunStatus = "queued" | "running" | "waiting" | "paused" | "completed" | "failed" | "cancelled"

/** Every {@link RunStatus}, in the order a run goes through them. */
export const runStatuses: readonly RunStatus[] = Object.freeze(["queued", "running", "waiting", "paused", "completed", "failed", "cancelled"])

/** The statuses after which nothing runs. */
export const finalRunStatuses: readonly RunStatus[] = Object.freeze(["completed", "failed", "cancelled"])

/** `true` for a final {@link RunStatus}: `completed`, `failed` or `cancelled`. */
export function isFinalRunStatus(status: unknown): status is "completed" | "failed" | "cancelled" {
  return typeof status === "string" && (finalRunStatuses as readonly string[]).includes(status)
}
