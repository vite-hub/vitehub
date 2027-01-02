/** The one argument of `run(context)`: the run that executes. */
export interface ScheduleRunContext<TPayload = unknown> {
  /** The attempt number, `1` for the first attempt of the run. */
  attempt: number
  /**
   * The run ID. A run on the Definition's cron keeps it for the same occurrence on Cloudflare and the Process Runtime.
   * Vercel, Netlify and Deno estimate `scheduledAt` from callback time, so a late retry can get another ID. Pass it to
   * Queue, Email or a Channel to dedupe one occurrence.
   */
  id: string
  /** The `payload` of `start()` or `run()`, after `schema` checked and changed it. `undefined` for a run on `cron`. */
  payload: TPayload
  /** The time the run is for: the cron occurrence, the `at` of `start()`, or the `scheduledAt` of `run()`. */
  scheduledAt: Date
  /** Aborts when the attempt ends. Pass it to `fetch()` and other calls, so they stop with the attempt. */
  signal: AbortSignal
  waitUntil(promise: PromiseLike<unknown>): void
}

export type ScheduleRunFunction<TPayload = unknown, TResult = unknown> = {
  bivarianceHack(context: ScheduleRunContext<TPayload>): TResult | Promise<TResult>
}["bivarianceHack"]

export interface ScheduleDefinitionInput<TPayload = unknown, TResult = unknown, TInput = TPayload> {
  /**
   * Set `false` to stop `useSchedule(name).run()`, the Console, and `vitehub schedule run` from starting a Definition with `cron`
   * outside its cron. Defaults to `true`.
   */
  manual?: boolean
  /**
   * Five-field cron expression, evaluated in `timeZone`. Leave it out for a Schedule that runs only when code starts it
   * with `useSchedule(name).start()`.
   */
  cron?: string
  /**
   * When an attempt fails, run it again: `{ limit, delay, backoff, maxDelay }`, with durations such as `"30s"`. Defaults to
   * no retries. Each retry waits inside the same invocation of the host, so keep the total below the time limit of the
   * host. `attempt` of the context counts the attempts, and the run keeps one `id`.
   */
  retries?: Retries
  run: ScheduleRunFunction<TPayload, TResult>
  /**
   * The name of the machine that runs this Schedule, such as `"home"`. Write it as a string literal. The app build
   * leaves the Schedule out, and `VITEHUB_RUNNER=home vite build` includes it. The Schedule must have `cron`.
   */
  runner?: string
  /**
   * A Standard Schema, such as a Zod or Valibot schema, that checks the payload of `start()` and `run()`. They return
   * `SCHEDULE_PAYLOAD_INVALID` when it fails. `run` gets the schema output. Only a Definition without `cron` takes one.
   */
  schema?: StandardSchemaV1<TInput, TPayload>
  /**
   * IANA time zone of `cron`, such as `"Europe/Madrid"`. Defaults to `"UTC"`. Every host follows daylight saving time:
   * a skipped local time runs once, shifted by the gap, and a repeated local time runs once. For host cron output
   * (Cloudflare, Vercel, Netlify, Deno), write it as a string literal so the build can read it.
   */
  timeZone?: string
  /**
   * The longest an attempt runs, such as `"5m"`. When it passes, `signal` aborts with a `ScheduleTimeoutError` and the
   * attempt fails. A number is refused with `RUNTIME_DURATION_INVALID`. Defaults to no timeout.
   */
  timeout?: Duration
}

export interface ScheduleDefinitionOptions {
  /**
   * Set `false` to stop `useSchedule(name).run()`, the Console, and `vitehub schedule run` from starting a Definition with `cron`
   * outside its cron. Defaults to `true`.
   */
  manual?: boolean
  /** IANA time zone of the cron, such as `"Europe/Madrid"`. Defaults to `"UTC"`. */
  timeZone?: string
}

export interface ScheduleDefinition<TPayload = unknown, TResult = unknown, TInput = TPayload> {
  /** Absent for a Schedule that runs only when code starts it with `useSchedule(name).start()`. */
  cron?: string
  retries?: Retries
  run: ScheduleRunFunction<TPayload, TResult>
  schema?: StandardSchemaV1<TInput, TPayload>
  /** IANA time zone of `cron`. Absent means UTC. */
  timeZone?: string
  timeout?: Duration
  options?: Omit<ScheduleDefinitionOptions, "timeZone">
}

export type ScheduleRegistryDefinition = ScheduleDefinition

export interface ScheduleDefinitionRegistry {
  [name: string]: () => Promise<{ default?: ScheduleRegistryDefinition } | ScheduleRegistryDefinition>
}

/** The status of a run, with the names of Workflow: `queued`, `running`, `completed` or `failed`. */
export type ScheduleRunStatus = Extract<RunStatus, "queued" | "running" | "completed" | "failed">

export type ScheduleRunAttemptStatus = Extract<RunStatus, "running" | "completed" | "failed">

export interface ScheduleRunError {
  message: string
  name?: string
  stack?: string
}

/** Serializable representation of a schedule invocation response. */
export type ScheduleRunResponse = SerializedResponse

export interface ScheduleRunRecord {
  attemptCount: number
  completedAt?: Date
  createdAt: Date
  error?: ScheduleRunError
  id: string
  scheduleId: string
  response?: ScheduleRunResponse
  scheduledAt: Date
  startedAt?: Date
  status: ScheduleRunStatus
  /** Name of the Schedule Definition that ran. */
  target: string
  updatedAt: Date
}

export interface ScheduleRunAttemptRecord {
  completedAt?: Date
  createdAt: Date
  error?: ScheduleRunError
  id: string
  runId: string
  startedAt: Date
  status: ScheduleRunAttemptStatus
  updatedAt: Date
}

export interface ScheduleRunListOptions {
  /** Only records whose ID starts with this prefix. Applied before `limit`. */
  idPrefix?: string
  /** Maximum number of records, newest scheduled occurrence first. */
  limit?: number
  scheduleId?: string
  /** Only records whose `scheduledAt` is at or after this time. Applied before `limit`. */
  since?: Date
}

export interface ScheduleRunStore {
  createAttempt: (attempt: ScheduleRunAttemptRecord) => Promise<ScheduleRunAttemptRecord> | ScheduleRunAttemptRecord
  createRun: (run: ScheduleRunRecord, options?: { oneShot?: boolean }) => Promise<ScheduleRunRecord> | ScheduleRunRecord
  getAttempt: (id: string) => Promise<ScheduleRunAttemptRecord | undefined> | ScheduleRunAttemptRecord | undefined
  getRun: (id: string) => Promise<ScheduleRunRecord | undefined> | ScheduleRunRecord | undefined
  /** Reads exact IDs in input order, with undefined for missing runs. */
  getRuns?: (ids: readonly string[]) => Promise<readonly (ScheduleRunRecord | undefined)[]> | readonly (ScheduleRunRecord | undefined)[]
  listAttempts: (runId: string) => Promise<ScheduleRunAttemptRecord[]> | ScheduleRunAttemptRecord[]
  /** Reads several histories using one request-scoped key snapshot when supported. */
  listRunsBatch?: (options: ScheduleRunListOptions[]) => Promise<ScheduleRunRecord[][]> | ScheduleRunRecord[][]
  listRuns: (options?: ScheduleRunListOptions) => Promise<ScheduleRunRecord[]> | ScheduleRunRecord[]
  updateAttempt: (id: string, patch: Partial<Pick<ScheduleRunAttemptRecord, "completedAt" | "error" | "status">> & { updatedAt: Date }) => Promise<ScheduleRunAttemptRecord | undefined> | ScheduleRunAttemptRecord | undefined
  updateRun: (id: string, patch: Partial<Pick<ScheduleRunRecord, "attemptCount" | "completedAt" | "error" | "response" | "startedAt" | "status">> & { updatedAt: Date }) => Promise<ScheduleRunRecord | undefined> | ScheduleRunRecord | undefined
}

export interface DiscoveredScheduleDefinition {
  /** False when the Definition sets `manual: false` or has no `cron`. Only these Definitions cannot run by name. */
  manual?: boolean
  /** True when the Definition declares no `cron`, so it runs only when code starts it with `useSchedule(name).start()`. */
  startable?: boolean
  /** Plugin that contributed the Definition through `vitehub.schedules`. Only set for contributed Definitions. */
  contributor?: string
  handler: string
  name: string
  /** Why the plugin contributed the Definition. Only set for contributed Definitions. */
  reason?: string
  /** The machine that runs this Schedule. Absent for a Schedule that runs with the app. */
  runner?: string
  source?: "server-schedules" | "vite-plugin-contribution" | "vite-suffix"
}
import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { SerializedResponse } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime/duration"
import type { RunStatus, Retries } from "@vite-hub/runtime/grammar"

/**
 * The Schedule Definitions of the app, by name. ViteHub writes it to `.vitehub/schedule.d.ts` from `server/schedules/`
 * and the Schedules that plugins contribute, so `useSchedule()` checks the name.
 */
export interface ScheduleRegistry {}

/** @internal Augmented when Schedule discovery writes a registry, even if it finds no Definitions. */
export interface ScheduleRegistryState {}

type RegistryName<TRegistry> = [keyof (TRegistry & ScheduleRegistryState)] extends [never] ? string : Extract<keyof TRegistry, string>

/** A Schedule name from `ScheduleRegistry`. Any string before ViteHub writes the registry. */
export type ScheduleName = RegistryName<ScheduleRegistry>

/**
 * A name that the code reads at runtime, such as from a request. It accepts a `string` value but not a string
 * literal, so a typo in a literal name still fails the type check.
 */
export type DynamicScheduleName<TName extends string> = TName & (string extends TName ? unknown : never)

/** When a started Schedule runs: once at `at`, or on each occurrence of `cron` until you cancel it. */
export type StartScheduleTiming =
  | {
    /** One run at this time: a `Date`, or an ISO 8601 date-time with a time zone, such as `"2026-11-08T09:00:00Z"`. */
    at: Date | string
    cron?: never
    timeZone?: never
  }
  | {
    at?: never
    /** Five-field cron expression. The Schedule runs on each occurrence until you cancel it. */
    cron: string
    /** IANA time zone of `cron`, such as `"Europe/Madrid"`. Defaults to `"UTC"`. */
    timeZone?: string
  }

/** The payload type that `start()` and `run()` of the Schedule `TName` take: the `schema` input when it has one. */
export type SchedulePayload<TName extends string> = TName extends keyof ScheduleRegistry
  ? ScheduleRegistry[TName] extends ScheduleDefinition<infer _TPayload, infer _TResult, infer TInput> ? TInput : unknown
  : unknown

export type StartScheduleOptions<TPayload = unknown> = StartScheduleTiming & {
  /** JSON value that `schema` checks, when the Definition has one. `run` receives the result as `context.payload`. */
  payload?: TPayload
}

/**
 * A Schedule that code started with `useSchedule(name).start()`. A Workflow instance holds it until its last run or
 * `cancel()`. Where the Workflow driver does not return the payload of an instance (Cloudflare and Vercel), `get()`
 * and `list()` return only `id`, `name` and `createdAt`.
 */
export interface StartedSchedule {
  /** One-time run. Absent for a cron Schedule. */
  at?: Date
  createdAt: Date
  cron?: string
  /** Pass it to `get()` and `cancel()`. Its runs use it as `scheduleId`. */
  id: string
  payload?: unknown
  /** Name of the Schedule Definition that runs. */
  name: string
  timeZone?: string
}

