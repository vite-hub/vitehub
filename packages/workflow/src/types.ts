import type { DelayInput, Duration } from "@vite-hub/runtime/duration"
import type { Page, PageOptions, ResolvedRetries, RetryBackoff, Retries } from "@vite-hub/runtime/grammar"
import type { Result } from "@vite-hub/runtime"

export type WorkflowDriver = "cloudflare" | "openworkflow" | "vercel"

export interface CloudflareWorkflowBinding<TPayload = unknown> {
  createBatch: (batch: Array<{ id: string, params?: TPayload }>) => Promise<CloudflareWorkflowInstance[]>
  get: (id: string) => Promise<CloudflareWorkflowInstance>
}

export interface CloudflareWorkflowInstance {
  id: string
  status: () => Promise<unknown>
  /** Stops the instance at its next step boundary. */
  pause: () => Promise<void>
  /** Runs the instance again from the start and forgets its step results. */
  restart: () => Promise<void>
  resume: () => Promise<void>
  /** Sends an event that `step.waitForEvent()` of the instance waits for. */
  sendEvent: (event: { payload: unknown, type: string }) => Promise<void>
  /** Stops the instance. Cloudflare rejects the call when the instance has already finished. */
  terminate: () => Promise<void>
}

export interface WorkflowSharedOptions {
  binding?: string
  name?: string
}

export interface CloudflareWorkflowDriverOptions extends WorkflowSharedOptions {
  driver: "cloudflare"
}

export interface VercelWorkflowDriverOptions extends WorkflowSharedOptions {
  driver: "vercel"
}

export interface OpenWorkflowPostgresOptions {
  namespaceId?: string
  runMigrations?: boolean
  schema?: string
  url?: WorkflowRuntimeConfigValue
}

export interface WorkflowRuntimeEnvDeclarationLike {
  default?: unknown
  kind: "env-variable"
  source?: {
    kind: "env"
    name: string
    names?: string[]
  }
}

export type WorkflowRuntimeConfigValue = string | WorkflowRuntimeEnvDeclarationLike

export interface OpenWorkflowSqliteOptions {
  namespaceId?: string
  path?: WorkflowRuntimeConfigValue
  runMigrations?: boolean
}

export interface OpenWorkflowWorkerOptions {
  /** How many runs one worker executes at once. Defaults to 10. Each Agent turn uses two runs. */
  concurrency?: number
}

/**
 * The OpenWorkflow worker that the Nitro server starts. `false` keeps the server from starting it, for apps that run
 * a separate worker process with `startOpenWorkflowWorker()`.
 */
export type OpenWorkflowWorkerOption = false | OpenWorkflowWorkerOptions

export interface OpenWorkflowDriverOptions extends WorkflowSharedOptions {
  postgres?: OpenWorkflowPostgresOptions
  driver: "openworkflow"
  /**
   * `vite dev` keeps runs in the local SQLite file, even when `DATABASE_URL` or `OPENWORKFLOW_POSTGRES_URL` is set.
   * `true` lets it use that storage, so the dev server can run the runs of a shared database. Builds ignore it.
   */
  remote?: boolean
  sqlite?: OpenWorkflowSqliteOptions
  worker?: OpenWorkflowWorkerOption
}

export interface InferredWorkflowDriverOptions extends WorkflowSharedOptions {
  postgres?: OpenWorkflowPostgresOptions
  driver?: undefined
  /** See `OpenWorkflowProviderOptions.remote`. */
  remote?: boolean
  sqlite?: OpenWorkflowSqliteOptions
  worker?: OpenWorkflowWorkerOption
}

export type WorkflowDriverOptions =
  | CloudflareWorkflowDriverOptions
  | OpenWorkflowDriverOptions
  | VercelWorkflowDriverOptions

export type WorkflowModuleDriverOptions =
  | InferredWorkflowDriverOptions
  | WorkflowDriverOptions

export type WorkflowOptions =
  | false
  | WorkflowModuleDriverOptions

export type ResolvedWorkflowOptions = WorkflowDriverOptions

/**
 * The Standard Schema interface (https://standardschema.dev), copied as the spec asks libraries to do. Zod, Valibot,
 * ArkType and others implement it.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>
    readonly types?: { readonly input: Input, readonly output: Output } | undefined
  }
}

export type StandardSchemaResult<Output> =
  | { readonly value: Output, readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<{ readonly message: string, readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined }> }

/** The failure of a failed Workflow Run. Every provider fills it, and it is safe to send as JSON. */
export interface WorkflowRunError {
  /** Code of the thrown error, when it has one. */
  code?: string
  message: string
  /** Name of the thrown error, when it is not `Error`. */
  name?: string
}

/**
 * The status of a run on every host. `waiting`: the run sleeps or waits for an event. `paused`: `pause()` stopped it at
 * a step boundary. `unknown`: the host does not know the run.
 */
export type WorkflowRunStatus = "queued" | "running" | "waiting" | "paused" | "completed" | "failed" | "cancelled" | "unknown"

export interface WorkflowRun<TPayload = unknown, TResult = unknown> {
  completedAt?: Date
  createdAt?: Date
  /** Set when `status` is `failed`. */
  error?: WorkflowRunError
  /** The driver that runs the run, as the config `driver` names it. */
  driver: WorkflowDriver
  id: string
  name?: string
  result?: TResult
  startedAt?: Date
  status: WorkflowRunStatus
  steps?: WorkflowRunStep[]
  metadata?: unknown
  payload?: TPayload
}

export interface WorkflowRunStep {
  attempt: number
  completedAt?: Date
  error?: { code?: string; message: string }
  id: string
  name: string
  /** The time a sleep step wakes. Only `step.sleep()` and `step.sleepUntil()` have it. */
  sleepUntil?: Date
  startedAt?: Date
  status: WorkflowRunStatus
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

/** The first argument of `run(event, step)`: the run that executes. */
export interface WorkflowRunEvent<TPayload = unknown> {
  /** The run ID. */
  id: string
  /** The Workflow name, its file path in `server/workflows/`. */
  name: string
  /** The payload of `start()`, after `schema` checked and changed it. */
  payload: TPayload
  /** When the run was created. */
  timestamp: Date
}

/** A Workflow Definition: `defineWorkflow({ schema, concurrency, run })`. Its file path is its name. */
export interface WorkflowDefinition<TPayload = unknown, TResult = unknown> {
  /**
   * The most runs of this Workflow that run at the same time, on all servers. A run that starts while the limit is
   * full waits until a run ends. Vercel cannot keep the count: a Vercel build fails with
   * `WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED`.
   */
  concurrency?: number
  /** @internal Identifies provider-generated Agent invocation recovery definitions. */
  internalAgentInvocationRecovery?: true
  /** @internal Identifies the Agent Workflow that the Agent package creates for an Agent turn. */
  internalAgentWorkflow?: true
  run(event: WorkflowRunEvent<TPayload>, step: WorkflowStep): TResult | Promise<TResult>
  /** A Standard Schema that checks the payload when a run starts. `start()` returns `WORKFLOW_PAYLOAD_INVALID` when it fails. */
  schema?: StandardSchemaV1<unknown, TPayload>
}

/**
 * The Workflow Definitions of the app, by name. ViteHub writes it to `.vitehub/workflow.d.ts` from the files in
 * `server/workflows/`, so `useWorkflow()` checks the name and the payload.
 */
export interface WorkflowRegistry {}

/** Discovered Agent Workflow names. ViteHub writes this registry to `.vitehub/workflow.d.ts`. */
export interface AgentWorkflowRegistry {}

/** A Workflow name from `WorkflowRegistry`. Any string before ViteHub writes the registry. */
export type WorkflowName = [keyof WorkflowRegistry] extends [never] ? string : Extract<keyof WorkflowRegistry, string>

export type WorkflowRunName = WorkflowName | Extract<keyof AgentWorkflowRegistry, string>

type RegistryEntry<TName extends string> = TName extends keyof WorkflowRegistry ? WorkflowRegistry[TName] : undefined

/** The payload type that `start()` takes: the schema input, or the payload type of `run`. */
export type WorkflowPayload<TName extends string> = RegistryEntry<TName> extends { schema: StandardSchemaV1<infer TInput, unknown> }
  ? TInput
  : RegistryEntry<TName> extends { run: (event: infer TEvent, ...rest: never[]) => unknown }
    ? TEvent extends { payload: infer TPayload } ? TPayload : unknown
    : unknown

type WorkflowRunValue<T> = WorkflowJson<T, Date | string | null>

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

type WorkflowRunResultValue<T> = T extends Response ? Response : WorkflowRunValue<T>

/** The stored `result` type of a run of the Workflow `TName`, inferred from its `run` function. */
export type WorkflowResult<TName extends string> = RegistryEntry<TName> extends { run: (...args: never[]) => infer TResult }
  ? WorkflowRunResultValue<Awaited<TResult>>
  : unknown

/** A run as `get()` returns it, with the stored payload and result types of the Workflow. */
export type WorkflowHandleRun<TPayload, TResult> = WorkflowRun<WorkflowRunValue<TPayload>, WorkflowRunResultValue<TResult>>

/** @internal Run data that a provider gives to ViteHub before ViteHub adds the step runner. */
export interface WorkflowProviderContext<TPayload = unknown> {
  id?: string
  name: string
  payload: TPayload
  driver: WorkflowDriver
  /** @internal The shared store of a Workflow that sets `concurrency`. The Cloudflare and OpenWorkflow runners pass it. */
  slots?: WorkflowConcurrencySlots
  /** Aborts when the run is cancelled. ViteHub passes it on to the `signal` of each step. */
  signal?: AbortSignal
  /** The durable primitives of the host. Without it, ViteHub runs the steps in memory. */
  step?: WorkflowProviderStep
  /** When the run was created. Defaults to the time the run starts executing. */
  timestamp?: Date
}

/**
 * @internal The place of one run in the count of its Workflow. `acquire` and `release` are safe to repeat, because a
 * provider can run a step again after a crash. The store frees the place of a run that ended without `release()`.
 */
export interface WorkflowConcurrencySlots {
  /** Gives the run a place when fewer than `limit` runs hold one. Returns `true` when the run holds a place. */
  acquire: (limit: number) => Promise<boolean>
  /** Frees the place for other runs. The run keeps a released mark until it ends. */
  release: () => Promise<void>
  /**
   * Starts or renews the lease of the code of the run, on each execution of the handler and while it runs. Returns
   * `false` when the run no longer holds its place, for example because the run was canceled and another run took the
   * place. A store keeps the place of a canceled run only while the lease runs, because only then can its code still run.
   * Returns `true` after `release()`, so a run that replays after its release step does not ask for a place again.
   */
  enter: () => Promise<boolean>
  /** Clears the lease of `enter()` when the code of the run stops: it ended, failed, or parked to sleep or wait. */
  leave: () => Promise<void>
  /** How long a lease lasts in milliseconds. The handler renews it while it runs. A store without a lease omits it. */
  lease?: number
}

/**
 * The durable primitives of one host. ViteHub maps `step.do`, `step.sleep`, `step.sleepUntil` and `step.waitForEvent`
 * onto them, after it adds the call-count suffix to each name. Each method must store its result under `name` and
 * return it on replay without running the work again. See `runtime/driver.ts`.
 */
export interface WorkflowProviderStep {
  /**
   * Runs `run` and stores its result. `run` is one attempt: it already applies `options.timeout`. The host retries it
   * as `options.retries` says, natively or with `runWithWorkflowRetries()`, and passes the attempt number from 1. It
   * must not retry an error that `isNonRetryableError()` accepts.
   */
  do: <TResult>(name: string, options: ResolvedWorkflowStepOptions, run: (attempt: number) => Promise<TResult>) => Promise<TResult>
  sleep: (name: string, milliseconds: number) => Promise<void>
  /** Sleeps until a date. Without it, ViteHub sleeps for the time that is left until the date. */
  sleepUntil?: (name: string, date: Date) => Promise<void>
  /** Waits for an event of `type`. ViteHub passes the `type` option, or the step name when the caller sets none. Resolves `null` after `timeout` milliseconds. */
  waitForEvent?: (name: string, options: { timeout?: number, type?: string }) => Promise<WorkflowEvent | null>
}

/** The options of a step with the default retries filled in. */
export interface ResolvedWorkflowStepOptions {
  retries: ResolvedRetries
  timeout?: WorkflowDuration
}

/** A duration such as `"30m"` or `"3 days"`, or a `Date` that the run must not start before. */
export type WorkflowStartDelay = DelayInput

export interface WorkflowStartOptions {
  /** Starts the run later. A `Date` in the past starts it now. */
  delay?: WorkflowStartDelay
  /** The run ID. A second `start()` with the same ID returns the first run. */
  id?: string
}

/** Omission is valid only when the payload accepts `undefined`. */
export type WorkflowStartArguments<TPayload> = undefined extends TPayload
  ? [payload?: TPayload, options?: WorkflowStartOptions]
  : [payload: TPayload, options?: WorkflowStartOptions]

/** One item of `startBatch()`. */
export interface WorkflowBatchItem<TPayload = unknown> extends WorkflowStartOptions {
  payload: TPayload
}

/** The result of `startBatch()`. An item that fails is in `errors` with its index. The other items start. */
export interface WorkflowBatchResult<TRun = WorkflowRun> {
  created: TRun[]
  errors: Array<{ code: WorkflowResultErrorCode, index: number, message: string }>
}

/**
 * What the host of a Workflow can do. A method that the host cannot run returns `WORKFLOW_OPERATION_UNSUPPORTED`, and
 * `inspectCapabilities()` from `@vite-hub/runtime/capabilities` gives the reason of each `false` flag.
 */
export type WorkflowCapabilities = Readonly<{
  /** The backoff kinds of `retries.backoff` that the host runs. */
  backoffs: readonly WorkflowStepBackoff[]
  cancel: boolean
  /** The host keeps the `concurrency` limit. */
  concurrency: boolean
  /** `start({ id })` sets the run ID. */
  customId: boolean
  /** `start({ delay })` starts the run later. */
  delay: boolean
  /** The host keeps runs after a restart of the process. `false` for inline runs. */
  durable: boolean
  /** `list()` reads the runs of the Workflow. */
  list: boolean
  pause: boolean
  restart: boolean
  resume: boolean
  /** The host keeps `retries.maxDelay`, the longest wait between two attempts. */
  retryMaxDelay: boolean
  sendEvent: boolean
  startBatch: boolean
  /** `get()` includes per-step inspection data in `run.steps`. `false` when the driver cannot inspect individual steps. */
  stepInspection: boolean
}>

/** Codes that the methods of `useWorkflow()` return in the `[error, data]` tuple. Config errors throw instead. */
export type WorkflowResultErrorCode =
  | "RUNTIME_DELAY_INVALID"
  | "RUNTIME_DURATION_INVALID"
  | "WORKFLOW_EVENT_INVALID"
  | "WORKFLOW_EVENT_NOT_WAITING"
  | "WORKFLOW_LIST_OPTIONS_INVALID"
  | "WORKFLOW_OPERATION_UNSUPPORTED"
  | "WORKFLOW_PAYLOAD_INVALID"
  | "WORKFLOW_PROVIDER_OPERATION_FAILED"
  | "WORKFLOW_RUN_ID_INVALID"
  | "WORKFLOW_RUN_NOT_FOUND"

type WorkflowCallResult<T> = Promise<Result<T, WorkflowResultErrorCode>>

/** The options of `list()`. */
export interface WorkflowListOptions extends PageOptions {
  /** Only the runs with this status, as `get()` reports it. */
  status?: Exclude<WorkflowRunStatus, "unknown">
}

/** One run in a page of `list()`. `get(id)` reads its payload, result, error and steps. */
export type WorkflowRunSummary = Pick<WorkflowRun, "completedAt" | "createdAt" | "driver" | "id" | "name" | "startedAt" | "status">

/** One page of `list()`, newest run first. `cursor` reads older runs. It is `null` on the last page. */
export type WorkflowRunList = Page<WorkflowRunSummary>

/** The client of one Workflow, from `useWorkflow(name)`. Each method returns `[error, data]`. */
export interface WorkflowClient<TPayload = unknown, TResult = unknown> {
  /** What the host of this Workflow can do. */
  readonly capabilities: WorkflowCapabilities
  /** Stops a run. A run that already ended is returned as it is. */
  cancel: (id: string) => WorkflowCallResult<WorkflowHandleRun<TPayload, TResult>>
  /** Starts a run after the response, through `waitUntil`. A failure goes to the log. */
  defer: (...args: WorkflowStartArguments<TPayload>) => void
  /** Reads a run. A run that the host does not know has `status: "unknown"`. */
  get: (id: string) => WorkflowCallResult<WorkflowHandleRun<TPayload, TResult>>
  /** Reads the runs of this Workflow, newest first, one page at a time. */
  list: (options?: WorkflowListOptions) => WorkflowCallResult<WorkflowRunList>
  readonly name: string
  /** Stops a run at the next step boundary. `resume()` continues it. */
  pause: (id: string) => WorkflowCallResult<WorkflowHandleRun<TPayload, TResult>>
  /** Runs the Workflow again from the start, with the same ID and payload. */
  restart: (id: string) => WorkflowCallResult<WorkflowHandleRun<TPayload, TResult>>
  resume: (id: string) => WorkflowCallResult<WorkflowHandleRun<TPayload, TResult>>
  /** Sends an event that `step.waitForEvent()` of the run receives. */
  sendEvent: (id: string, event: { payload?: unknown, type: string }) => WorkflowCallResult<{ id: string }>
  start: (...args: WorkflowStartArguments<TPayload>) => WorkflowCallResult<WorkflowHandleRun<TPayload, TResult>>
  startBatch: (items: Array<WorkflowBatchItem<TPayload>>) => WorkflowCallResult<WorkflowBatchResult<WorkflowHandleRun<TPayload, TResult>>>
}

/**
 * Maps Workflow names to module loaders. The registry does not know each
 * payload type, so it uses `never` as the payload. A definition with any
 * payload type fits without a cast.
 */
export interface WorkflowDefinitionRegistry {
  [name: string]: (() => Promise<{ default?: WorkflowDefinition, [exportName: string]: unknown } | WorkflowDefinition>) & {
    /** @internal Identifies provider-generated Agent invocation recovery definitions without evaluating their modules. */
    internalAgentInvocationRecovery?: true
  }
}

export interface DiscoveredWorkflowDefinition {
  agentIdentity?: string
  /** Name of the Vite plugin that contributed the definition through `vitehub.workflows`. */
  contributor?: string
  /** The absolute path of the file that default-exports the definition. It is not the `run` function. */
  handler: string
  name: string
  /** Why the plugin contributed the definition. */
  reason?: string
  source?: "agent-workflow" | "agent-workflow-recovery" | "inline" | "server-workflows" | "vite-plugin-contribution" | "vite-suffix"
  sourceRootDir?: string
}
