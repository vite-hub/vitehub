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
  return retryBackoffs.some(backoff => backoff === value)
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
  return finalRunStatuses.some(final => final === status)
}

/**
 * A duration string such as `"30s"`, `"5m"`, `"30 seconds"`, or `"1 day"`. Every host and every option
 * (`step.sleep()`, `timeout`, `retries.delay`, `waitForEvent()`, `start({ delay })`) reads it the same way. A number
 * is not a duration.
 */
export type WorkflowDuration = Duration

/**
 * How the wait between retries grows. `constant` keeps `delay`, `linear` waits `delay * retry`, `exponential` doubles
 * it after each retry.
 */
export type WorkflowStepBackoff = RetryBackoff

/** When a step runs again after it throws. The defaults are `{ limit: 3, delay: '10 seconds', backoff: 'exponential' }`. */
export type WorkflowStepRetries = Retries

/**
 * The options of `step.do()`. `timeout` is the time limit of one attempt: when it passes, the `signal` of the step
 * aborts and the attempt fails with `WORKFLOW_STEP_TIMEOUT`.
 */
export interface WorkflowStepOptions {
  retries?: WorkflowStepRetries
  timeout?: WorkflowDuration
}

/** The argument of a `step.do()` callback. */
export interface WorkflowStepContext {
  /** The attempt number, `1` for the first run of the step. */
  attempt: number
  /** Aborts when the `timeout` of the step passes. Pass it to `fetch()` and other calls, so they stop with the attempt. */
  signal: AbortSignal
}

/** An event that `sendEvent()` gives to a run, as `step.waitForEvent()` returns it. */
export interface WorkflowEvent<TPayload = unknown> {
  payload: TPayload
  timestamp: Date
  type: string
}

export interface WorkflowWaitForEventOptions {
  /** Waits only for events of this type. Without it, the type is the step name, so `waitForEvent('approval')` waits for `sendEvent(id, { type: 'approval' })`. */
  type?: string
  /** How long to wait. When it passes, `waitForEvent()` returns `null`. Without it, the run waits until an event comes. */
  timeout?: WorkflowDuration
}

/**
 * The second argument of `run(event, step)`. Each method takes a name that is unique in the run: a host stores the
 * result under that name and returns it on replay without running the work again. A name used twice gets a suffix
 * by call order, so a loop can call `step.do("send", ...)` many times.
 */
export interface WorkflowStep {
  /**
   * Runs `run` once and stores its result. The result is JSON on every host: a `Date` comes back as its ISO string, and
   * `undefined` in an object goes away.
   */
  do: {
    <T>(name: string, run: (context: WorkflowStepContext) => T | Promise<T>): Promise<WorkflowJson<Awaited<T>>>
    <T>(name: string, options: WorkflowStepOptions, run: (context: WorkflowStepContext) => T | Promise<T>): Promise<WorkflowJson<Awaited<T>>>
  }
  /** Sleeps for a duration such as `'1 day'`. Durable hosts free the worker while the run sleeps. */
  sleep: (name: string, duration: WorkflowDuration) => Promise<void>
  /** Sleeps until a date. A date in the past returns at once. */
  sleepUntil: (name: string, date: Date) => Promise<void>
  /**
   * Waits for `sendEvent(id, { type, payload })`. Returns `null` when `timeout` passes first. An event sent before the
   * wait is kept for it.
   */
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The payload comes from a sendEvent() call in another request, so no input at this call site can type it.
  waitForEvent: <TPayload = unknown>(name: string, options?: WorkflowWaitForEventOptions) => Promise<WorkflowEvent<TPayload> | null>
}

/**
 * The JSON form of `T`, as a host stores it: a `Date` becomes `TDate` (its ISO string), `undefined` in an array becomes
 * `null`, and a value with functions becomes `unknown`.
 */
export type WorkflowJson<T, TDate = string> = T extends string | number | boolean | null | undefined | void ? T
  : T extends Date ? TDate
  : T extends readonly unknown[] ? { [K in keyof T]: WorkflowJson<T[K], TDate> | (undefined extends T[K] ? null : never) }
  : T extends object ? WorkflowJsonObject<T, TDate>
  : unknown

type WorkflowJsonObject<T extends object, TDate> = [keyof T] extends [never] ? unknown
  : { [K in keyof T]-?: Extract<T[K], (...args: never[]) => unknown> }[keyof T] extends never
    ? { [K in keyof T as K extends string | number ? K : never]: WorkflowJson<T[K], TDate> }
    : unknown
