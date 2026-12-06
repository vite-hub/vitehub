import type { Duration, Result } from "@vite-hub/runtime"

export type WorkflowDriver = "cloudflare" | "openworkflow" | "vercel"

export interface CloudflareWorkflowBinding<TPayload = unknown> {
  createBatch: (batch: Array<{ id: string, params?: TPayload }>) => Promise<CloudflareWorkflowInstance[]>
  get: (id: string) => Promise<CloudflareWorkflowInstance>
}

export interface CloudflareWorkflowInstance {
  id: string
  status: () => Promise<unknown>
  /** Sends an event that `step.waitForEvent()` of the instance waits for. */
  sendEvent?: (event: { payload: unknown, type: string }) => Promise<void>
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

/** The failure of a failed Workflow Run. Every provider fills it, and it is safe to send as JSON. */
export interface WorkflowRunError {
  /** Code of the thrown error, when it has one. */
  code?: string
  message: string
  /** Name of the thrown error, when it is not `Error`. */
  name?: string
}

export interface WorkflowRun<TPayload = unknown, TResult = unknown> {
  completedAt?: Date
  createdAt?: Date
  /** Set when `status` is `failed`. */
  error?: WorkflowRunError
  id: string
  provider: WorkflowDriver
  result?: TResult
  startedAt?: Date
  status: WorkflowRunStatus
  steps?: WorkflowRunStep[]
  metadata?: unknown
  payload?: TPayload
}

export type WorkflowRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "unknown"

export interface WorkflowRunStep {
  attempt: number
  completedAt?: Date
  error?: { code?: string; message: string }
  id: string
  name: string
  /** The time a sleep step wakes. Only a `context.sleep()` step has it. */
  sleepUntil?: Date
  startedAt?: Date
  status: WorkflowRunStatus
}

/** How the wait between retries grows: `exponential` doubles it after each retry, `constant` keeps it. */
export type WorkflowStepBackoff = "constant" | "exponential"

/** When a step runs again after it throws. The defaults are `{ limit: 3, delay: '10 seconds', backoff: 'exponential' }`. */
export interface WorkflowStepRetries {
  backoff?: WorkflowStepBackoff
  /** How long to wait before the first retry. */
  delay?: WorkflowDuration
  /** How many times to run the step again after the first attempt fails. `0` runs it once. */
  limit?: number
}

/**
 * The options of one step. A step file exports them as `retries` and `timeout`. `timeout` is the time limit of one
 * attempt: when it passes, the step's `signal` aborts and the attempt fails with `WORKFLOW_STEP_TIMEOUT`.
 */
export interface WorkflowStepOptions {
  retries?: WorkflowStepRetries
  timeout?: WorkflowDuration
}

/** The second argument of a step function. */
export interface WorkflowStepContext {
  /** Aborts when the `timeout` of the step passes. Pass it to `fetch()` and other calls that take a signal. */
  signal: AbortSignal
}

export type WorkflowStepFunction<TInput = unknown, TResult = unknown> = (input: TInput, context: WorkflowStepContext) => TResult | Promise<TResult>

export interface WorkflowProviderStep {
  do?: <TResult>(
    name: string,
    options: WorkflowStepOptions,
    run: () => TResult | Promise<TResult>,
  ) => Promise<TResult>
  /** Sleeps for a number of milliseconds. ViteHub names each sleep by call order. */
  sleep?: (name: string, milliseconds: number) => Promise<void>
  /** Sleeps until a date. Without it, ViteHub sleeps for the time that is left until the date. */
  sleepUntil?: (name: string, date: Date) => Promise<void>
  /**
   * Waits durably until `resumeWorkflow(token, value)` sends the signal, and returns the value. ViteHub names each
   * wait by call order (`signal-1`, `signal-2`).
   */
  waitForSignal?: (name: string, token: string) => Promise<unknown>
}

/**
 * A signal of one run, from `context.createSignal()`. Give `token` to the code that will resume the run, such as the
 * webhook URL of an outside service. `wait()` returns the value of `resumeWorkflow(token, value)`.
 */
export interface WorkflowSignal<TValue = unknown> {
  /**
   * The token of this signal. It is the same on each replay of the run. It is not a secret: check the caller, such as
   * a webhook signature, before you pass a token from a request to `resumeWorkflow()`.
   */
  readonly token: string
  /** Waits until `resumeWorkflow(token, value)` sends the signal, and returns the value. */
  wait: () => Promise<TValue>
}

export type WorkflowDurationUnit = "second" | "minute" | "hour" | "day" | "week" | "month" | "year"

/**
 * A sleep duration: milliseconds, or a string such as `'30 seconds'` or `'1 day'`. Cloudflare and OpenWorkflow read
 * this form the same way. A month is 30 days and a year is 365.25 days.
 */
export type WorkflowDuration = number | `${number} ${WorkflowDurationUnit}` | `${number} ${WorkflowDurationUnit}s`

/**
 * The step files of each folder Workflow, by Workflow name and step name. ViteHub writes it to
 * `.vitehub/workflow.d.ts` from the numbered files in `server/workflows/<name>/`.
 */
export interface WorkflowStepRegistry {}

/**
 * The Workflow Definitions of the app, by name. ViteHub writes it to `.vitehub/workflow.d.ts` from the files in
 * `server/workflows/`, so `startWorkflow()` checks the name and the payload.
 */
export interface WorkflowRegistry {}

/** Discovered Agent Workflow names. ViteHub writes this registry to `.vitehub/workflow.d.ts`. */
export interface AgentWorkflowRegistry {}

/** A Workflow name from `WorkflowRegistry`. Any string before ViteHub writes the registry. */
export type WorkflowName = [keyof WorkflowRegistry] extends [never] ? string : Extract<keyof WorkflowRegistry, string>

export type WorkflowRunName = WorkflowName | Extract<keyof AgentWorkflowRegistry, string>

/** The payload type of the Workflow `TName`, from the `payload` that its handler reads. */
export type WorkflowPayload<TName extends string> = TName extends keyof WorkflowRegistry
  ? WorkflowRegistry[TName] extends { handler: (context: infer TContext) => unknown }
    ? TContext extends { payload: infer TPayload } ? TPayload : unknown
    : unknown
  : unknown

type WorkflowRunValue<T> = T extends string | number | boolean | null | undefined | void ? T
  : T extends Date ? Date | string | null
  : T extends readonly unknown[] ? { [K in keyof T]: WorkflowRunValue<T[K]> | (undefined extends T[K] ? null : never) }
  : T extends object ? WorkflowRunObject<T>
  : unknown

type WorkflowRunObject<T extends object> = [keyof T] extends [never] ? unknown
  : { [K in keyof T]-?: Extract<T[K], (...args: never[]) => unknown> }[keyof T] extends never
    ? { [K in keyof T as K extends string | number ? K : never]: WorkflowRunValue<T[K]> }
    : unknown

type WorkflowRunResultValue<T> = T extends Response ? Response : WorkflowRunValue<T>

/** The stored `result` type of a run of the Workflow `TName`, inferred from its handler. */
export type WorkflowResult<TName extends string> = TName extends keyof WorkflowRegistry
  ? WorkflowRegistry[TName] extends { handler: (context: never) => infer TResult } ? WorkflowRunResultValue<Awaited<TResult>> : unknown
  : unknown

export type NamedWorkflowRun<TName extends string> = WorkflowRun<WorkflowRunValue<WorkflowPayload<TName>>, WorkflowResult<TName>>

type WorkflowHandleRun<TPayload, TResult> = WorkflowRun<WorkflowRunValue<TPayload>, WorkflowRunResultValue<TResult>>

/** A step runs one input through its step file, inside a durable provider step. */
export type WorkflowStep<TStep> = TStep extends (...args: infer TArguments) => infer TResult
  ? (...input: TArguments extends [] ? [] : TArguments extends [unknown, ...unknown[]] ? [input: TArguments[0]] : [input?: TArguments[0]]) => Promise<Awaited<TResult>>
  : never

type StepsInFolder<TFolder> = TFolder extends unknown ? keyof TFolder : never
type StepInFolder<TFolder, TStep> = TFolder extends unknown ? TStep extends keyof TFolder ? WorkflowStep<TFolder[TStep]> : never : never
type WorkflowStepFolders = WorkflowStepRegistry[keyof WorkflowStepRegistry]

/**
 * The step functions of the folder Workflows. A definition does not name its Workflow, so `steps` has the steps of
 * every folder Workflow: a step name that no folder has is a type error. A shared step name accepts only inputs
 * valid for all its implementations and returns any of their results. At runtime, a Workflow gets only its own steps.
 */
export type WorkflowSteps = {
  readonly [TStep in StepsInFolder<WorkflowStepFolders>]: StepInFolder<WorkflowStepFolders, TStep>
}

/** Run data that a provider gives to ViteHub before ViteHub adds the step runner. */
export interface WorkflowProviderContext<TPayload = unknown> {
  id?: string
  name: string
  payload: TPayload
  provider: WorkflowDriver
  /** @internal The shared store of a Workflow that sets `concurrency`. The Cloudflare and OpenWorkflow runners pass it. */
  slots?: WorkflowConcurrencySlots
  step?: WorkflowProviderStep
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

/** The one object that a Workflow handler receives: the `payload` of the run, the run data, `sleep`, and `steps`. */
export interface WorkflowExecutionContext<TPayload = unknown> extends Omit<WorkflowProviderContext<TPayload>, "step"> {
  /**
   * Makes a signal that the run can wait for. `resumeWorkflow(signal.token, value)` ends the wait of
   * `signal.wait()`. Only a folder Workflow's `index.ts` can wait: in a single-file Workflow, `wait()` throws
   * `WORKFLOW_ROOT_STEP_SIGNAL`. The wait is durable on Cloudflare and OpenWorkflow. Inline runs (`vite dev`) wait in
   * memory. Vercel does not support signals yet: `createSignal()` throws `WORKFLOW_SIGNAL_VERCEL_UNSUPPORTED`.
   */
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The value comes from a resumeWorkflow() call in another request, so no input at this call site can type it.
  createSignal: <TValue = unknown>() => WorkflowSignal<TValue>
  /** The provider step runner. Use `context.sleep()` to sleep and `context.createSignal()` to wait for a signal. */
  step?: Omit<WorkflowProviderStep, "sleep" | "sleepUntil" | "waitForSignal">
  /**
   * Sleeps for a duration such as `'1 day'` or a number of milliseconds, or until a `Date`. Only a folder Workflow's
   * `index.ts` can sleep. In a single-file Workflow it throws `WORKFLOW_ROOT_STEP_SLEEP`. The sleep is durable on
   * Cloudflare and OpenWorkflow. Inline runs (`vite dev` and Vercel handlers) wait with a timer, which is not durable.
   */
  sleep: (until: WorkflowDuration | Date) => Promise<void>
  /** Step functions from the numbered files in the Workflow folder. Empty when the Workflow has no step files. */
  steps: WorkflowSteps
}

export type WorkflowHandler<TPayload = unknown, TResult = unknown> = (
  context: WorkflowExecutionContext<TPayload>,
) => TResult | Promise<TResult>

export type WorkflowRunIdValue =
  | boolean
  | null
  | number
  | string
  | undefined
  | { readonly [key: string]: WorkflowRunIdValue }
  | readonly WorkflowRunIdValue[]

export interface WorkflowCreateOptions<TPayload = unknown, TResult = unknown> {
  handler?: WorkflowHandler<TPayload, TResult>
  id?: (context: { name: string, payload?: TPayload }) => Promise<WorkflowRunIdValue> | WorkflowRunIdValue
  /** @internal Identifies the Agent Workflow handler that the Agent package creates for an Agent turn. */
  internalAgentWorkflow?: true
  name?: string
  rootStep?: boolean
}

/** Options of `defineWorkflow()`, next to `handler`. */
export interface WorkflowDefinitionOptions<TPayload = unknown, TResult = unknown> {
  /**
   * The most runs of this Workflow that run their handler at the same time, on all servers. A run that starts while the
   * limit is full waits until a run ends. Cloudflare and OpenWorkflow keep the count in their store. Vercel cannot
   * keep it, so a Vercel build fails with `WORKFLOW_CONCURRENCY_VERCEL_UNSUPPORTED`.
   */
  concurrency?: number
  /** Vercel native entry. Vercel calls it with the provider context only, so it gets no step runner. */
  native?: (context: WorkflowProviderContext<TPayload>) => TResult | Promise<TResult>
  rootStep?: boolean
}

/** A Workflow Definition: `defineWorkflow({ handler, ...options })`. Its file path is its name. */
export interface WorkflowDefinition<TPayload = unknown, TResult = unknown> extends WorkflowDefinitionOptions<TPayload, TResult> {
  /** @internal Identifies provider-generated Agent invocation recovery definitions. */
  internalAgentInvocationRecovery?: true
  /** @internal Identifies the inline Agent Workflow handler that the Agent package creates for an Agent turn. */
  internalAgentWorkflow?: true
  handler: WorkflowHandler<TPayload, TResult>
}

/** Omission is valid only when the handler accepts undefined. */
export type WorkflowStartArguments<TPayload> = undefined extends TPayload
  ? [payload?: TPayload, options?: WorkflowStartOptions]
  : [payload: TPayload, options?: WorkflowStartOptions]

/**
 * Codes that `startWorkflow()`, `getWorkflowRun()`, `cancelWorkflow()`, `resumeWorkflow()`, and the methods of a
 * WorkflowHandle return in the `[error, data]` tuple. Config errors throw instead.
 */
export type WorkflowResultErrorCode =
  | "RUNTIME_DURATION_INVALID"
  | "WORKFLOW_CLOUDFLARE_RUN_ID_INVALID"
  | "WORKFLOW_OPERATION_UNSUPPORTED"
  | "WORKFLOW_PROVIDER_OPERATION_FAILED"
  | "WORKFLOW_R0014"
  | "WORKFLOW_RUN_ID_UNSUPPORTED"
  | "WORKFLOW_SIGNAL_NOT_WAITING"
  | "WORKFLOW_SIGNAL_TOKEN_INVALID"
  | "WORKFLOW_START_DELAY_INVALID"

/** `cancel()`, `getRun()`, and `start()` return `[error, data]`, as `cancelWorkflow()`, `getWorkflowRun()`, and `startWorkflow()` do. */
export interface WorkflowHandle<TPayload = unknown, TResult = unknown> {
  cancel: (id: string) => Promise<Result<WorkflowHandleRun<TPayload, TResult>, WorkflowResultErrorCode>>
  /** Starts a run after the response, through `waitUntil`. A failure goes to the log. */
  defer: (...args: WorkflowStartArguments<TPayload>) => void
  getRun: (id: string) => Promise<Result<WorkflowHandleRun<TPayload, TResult>, WorkflowResultErrorCode>>
  name: string
  start: (...args: WorkflowStartArguments<TPayload>) => Promise<Result<WorkflowHandleRun<TPayload, TResult>, WorkflowResultErrorCode>>
}

/** A duration such as `"30m"` or `"3 days"`, or a `Date` that the run must not start before. */
export type WorkflowStartDelay = Duration | Date

export interface WorkflowStartOptions {
  /** Starts the run later. A `Date` in the past starts it now. */
  delay?: WorkflowStartDelay
  id?: string
}

export interface WorkflowSignalResult {
  id: string
  provider: WorkflowDriver
}

/**
 * Maps Workflow names to module loaders. The registry does not know each
 * payload type, so it uses `never` as the payload. A definition with any
 * payload type fits without a cast.
 */
export interface WorkflowDefinitionRegistry {
  [name: string]: (() => Promise<{ default?: WorkflowDefinition<never, unknown>, [exportName: string]: unknown } | WorkflowDefinition<never, unknown>>) & {
    /** @internal Identifies provider-generated Agent invocation recovery definitions without evaluating their modules. */
    internalAgentInvocationRecovery?: true
  }
}

export interface DiscoveredWorkflowDefinition {
  agentIdentity?: string
  handler: string
  name: string
  source?: "agent-workflow" | "agent-workflow-recovery" | "inline" | "server-workflows" | "vite-suffix"
  sourceRootDir?: string
  steps?: string[]
}
