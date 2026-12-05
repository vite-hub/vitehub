import type { ResolvedWorkflowStepOptions, WorkflowDefinition, WorkflowDuration, WorkflowDurationUnit, WorkflowEvent, WorkflowProviderContext, WorkflowProviderStep, WorkflowStep, WorkflowStepContext, WorkflowStepRetries } from "../types.ts"
import { isResponse, serializeResponse } from "@vite-hub/runtime/internal/response"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { isNonRetryableError, NonRetryableError, unsupportedWorkflowOperation } from "../errors.ts"
import { runInWorkflowPlace } from "./concurrency.ts"
import { getWorkflowDevRecorder } from "./dev-recorder.ts"
import { isRecord } from "@vite-hub/internal/object"

export type { ResolvedWorkflowStepOptions }

const defaultRetries = {
  backoff: "exponential",
  delay: "10 seconds",
  limit: 3,
} satisfies Required<WorkflowStepRetries>

const stepOptionKeys = new Set(["retries", "timeout"])
const retryOptionKeys = new Set(["backoff", "delay", "limit"])
const backoffs = new Set(["constant", "exponential", "linear"])

/**
 * Checks the options of a step and fills in the default retries. `step.do()` and every provider read the options
 * through this function, so an invalid value fails the same way everywhere.
 */
export function resolveWorkflowStepOptions(step: string, options: unknown): ResolvedWorkflowStepOptions {
  const invalid = (option: string, value: unknown) => workflowErrorDiagnostics.WORKFLOW_STEP_OPTIONS_INVALID({
    option,
    step,
    value: typeof value === "string" ? JSON.stringify(value) : String(value),
  })
  if (options === undefined) return { retries: { ...defaultRetries } }
  if (!isRecord(options)) throw invalid("options", options)
  for (const key of Object.keys(options)) if (!stepOptionKeys.has(key)) throw invalid(key, options[key])

  const retries = options.retries ?? {}
  if (!isRecord(retries)) throw invalid("retries", retries)
  for (const key of Object.keys(retries)) if (!retryOptionKeys.has(key)) throw invalid(`retries.${key}`, retries[key])
  const { backoff = defaultRetries.backoff, delay = defaultRetries.delay, limit = defaultRetries.limit } = retries
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0) throw invalid("retries.limit", limit)
  if (toDurationMilliseconds(delay) === undefined) throw invalid("retries.delay", delay)
  if (typeof backoff !== "string" || !backoffs.has(backoff)) throw invalid("retries.backoff", backoff)

  const timeout = options.timeout
  if (timeout !== undefined && !toDurationMilliseconds(timeout)) throw invalid("timeout", timeout)
  // SAFETY: The checks above accept only a backoff name and durations.
  return { retries: { backoff: backoff as Required<WorkflowStepRetries>["backoff"], delay: delay as WorkflowDuration, limit }, ...(timeout === undefined ? {} : { timeout: timeout as WorkflowDuration }) }
}

/** The wait in milliseconds before retry number `retry` (1 for the first retry). */
export function workflowRetryDelay(retries: Required<WorkflowStepRetries>, retry: number): number {
  // SAFETY: `resolveWorkflowStepOptions` accepted `delay`, so it is a valid duration.
  const delay = toDurationMilliseconds(retries.delay)!
  if (retries.backoff === "constant") return delay
  if (retries.backoff === "linear") return delay * retry
  return delay * 2 ** (retry - 1)
}

/**
 * Runs `attempt` and retries it as `options.retries` says. A host without native retries calls it in its
 * `WorkflowProviderStep.do()`. `wait` sleeps between attempts: a timer in memory, or a durable sleep.
 */
export async function runWithWorkflowRetries<TResult>(
  options: ResolvedWorkflowStepOptions,
  attempt: (attempt: number) => Promise<TResult>,
  wait: (milliseconds: number, retry: number) => Promise<void>,
): Promise<TResult> {
  for (let number = 1; ; number++) {
    try {
      return await attempt(number)
    }
    catch (error) {
      if (isNonRetryableError(error) || number > options.retries.limit) throw error
      await wait(workflowRetryDelay(options.retries, number), number)
    }
  }
}

const maxTimerDelay = 2_147_483_647

function onTimeout(milliseconds: number, callback: () => void): () => void {
  const deadline = Date.now() + milliseconds
  let timer: ReturnType<typeof setTimeout>
  const arm = () => {
    timer = setTimeout(() => Date.now() >= deadline ? callback() : arm(), Math.min(Math.max(deadline - Date.now(), 0), maxTimerDelay))
  }
  arm()
  return () => clearTimeout(timer)
}

/**
 * Runs one attempt of a step. When `timeout` passes, the step's `signal` aborts and the attempt fails with
 * `WORKFLOW_STEP_TIMEOUT`, so the host retries it. The signal also aborts when `runSignal` aborts. A step that ignores
 * the signal keeps running in the background: JavaScript cannot stop a promise.
 */
export async function runWorkflowStepAttempt<TResult>(
  step: string,
  timeout: WorkflowDuration | undefined,
  run: (context: WorkflowStepContext) => TResult | Promise<TResult>,
  attempt = 1,
  runSignal?: AbortSignal,
): Promise<TResult> {
  const controller = new AbortController()
  const abortFromRun = () => controller.abort(runSignal?.reason)
  if (runSignal?.aborted) abortFromRun()
  runSignal?.addEventListener("abort", abortFromRun, { once: true })
  const milliseconds = timeout === undefined ? undefined : toDurationMilliseconds(timeout)
  let cancel = () => {}
  try {
    if (milliseconds === undefined) return await run({ attempt, signal: controller.signal })
    const label = typeof timeout === "number" ? `${timeout} ms` : String(timeout)
    const expired = new Promise<never>((_resolve, reject) => {
      cancel = onTimeout(milliseconds, () => {
        const error = workflowErrorDiagnostics.WORKFLOW_STEP_TIMEOUT({ step, timeout: label })
        controller.abort(error)
        reject(error)
      })
    })
    return await Promise.race([Promise.resolve().then(() => run({ attempt, signal: controller.signal })), expired])
  }
  finally {
    cancel()
    runSignal?.removeEventListener("abort", abortFromRun)
  }
}

const timedAttempts = new WeakSet<(...args: never[]) => unknown>()

/** Adds a timeout once. The attempts that `step.do()` gives a host already have one, so this returns them as they are. */
export function withWorkflowStepTimeout<TResult>(
  name: string,
  timeout: WorkflowDuration | undefined,
  run: () => TResult | Promise<TResult>,
): () => TResult | Promise<TResult> {
  if (timeout === undefined || timedAttempts.has(run)) return run
  const attempt = () => runWorkflowStepAttempt(name, timeout, run)
  timedAttempts.add(attempt)
  return attempt
}

const durationUnits = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
  month: 2_592_000_000,
  year: 31_557_600_000,
} satisfies Record<WorkflowDurationUnit, number>

const durationPattern = /^(\d+(?:\.\d+)?) (second|minute|hour|day|week|month|year)s?$/

/** The milliseconds of a `WorkflowDuration`: a number of 0 or more, or a string such as `'30 seconds'`. */
export function toDurationMilliseconds(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined
  if (typeof value !== "string") return undefined
  const match = durationPattern.exec(value)
  // SAFETY: The pattern only matches the unit names of `durationUnits`.
  return match ? Number(match[1]) * durationUnits[match[2] as WorkflowDurationUnit] : undefined
}

function toDuration(step: string, value: unknown): number {
  const milliseconds = toDurationMilliseconds(value)
  if (milliseconds !== undefined) return milliseconds
  throw workflowErrorDiagnostics.WORKFLOW_SLEEP_DURATION_INVALID({ name: step, value: typeof value === "string" ? JSON.stringify(value) : String(value) })
}

function toDate(step: string, value: unknown): Date {
  if (Object.prototype.toString.call(value) === "[object Date]") {
    // SAFETY: The tag check above accepts a Date from any realm.
    const date = new Date((value as Date).getTime())
    if (Number.isFinite(date.getTime())) return date
  }
  throw workflowErrorDiagnostics.WORKFLOW_SLEEP_DURATION_INVALID({ name: step, value: String(value) })
}

/** Waits for `milliseconds`, in slices that fit `setTimeout`. Rejects with the reason of `signal` when it aborts. */
export async function waitInMemory(milliseconds: number, signal?: AbortSignal): Promise<void> {
  const until = Date.now() + milliseconds
  for (let left = milliseconds; left > 0; left = until - Date.now()) {
    signal?.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", abort)
        resolve()
      }, Math.min(left, maxTimerDelay))
      const abort = () => {
        clearTimeout(timer)
        reject(signal?.reason)
      }
      signal?.addEventListener("abort", abort, { once: true })
    })
  }
  signal?.throwIfAborted()
}

/**
 * A step runner that keeps results in memory. ViteHub uses it when a host gives no `step`, such as a Cloudflare
 * runner without the Workflows binding in `vite dev`. A replay in another process runs the steps again.
 */
export function createMemoryWorkflowStep(memo: Map<string, unknown> = new Map(), signal?: AbortSignal): WorkflowProviderStep {
  const once = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
    // SAFETY: Each name stores the result of the one call that wrote it.
    if (memo.has(name)) return memo.get(name) as T
    const value = await run()
    memo.set(name, value)
    return value
  }
  return {
    do: async (name, options, attempt) => await once(name, async () => {
      const recorder = getWorkflowDevRecorder()
      const run = () => runWithWorkflowRetries(options, attempt, async milliseconds => await waitInMemory(milliseconds, signal))
      return recorder ? await recorder.step(name, run) : await run()
    }),
    sleep: async (name, milliseconds) => await once(name, async () => await waitInMemory(milliseconds, signal)),
    waitForEvent: async () => {
      throw unsupportedWorkflowOperation("vercel", "wait-for-event")
    },
  }
}

function invalidStep(method: string, reason: string) {
  return workflowErrorDiagnostics.WORKFLOW_STEP_INVALID({ method, reason })
}

/**
 * Builds the `step` of `run(event, step)` on the primitives of one host. Each name gets a call-count suffix after its
 * first use (`send`, `send#2`, `send#3`), so a loop can repeat a name and the host still stores each call apart.
 */
export function createWorkflowStep(provider: WorkflowProviderStep, context: Pick<WorkflowProviderContext, "provider" | "signal">): WorkflowStep {
  const counts = new Map<string, number>()
  const key = (method: string, name: unknown): string => {
    if (typeof name !== "string" || !name) throw invalidStep(method, "needs a non-empty name as its first argument.")
    const count = (counts.get(name) ?? 0) + 1
    counts.set(name, count)
    return count === 1 ? name : `${name}#${count}`
  }
  type StepFunction<T> = (context: WorkflowStepContext) => T | Promise<T>
  async function runStep<T>(name: string, optionsOrRun: unknown, maybeRun?: StepFunction<T>): Promise<Awaited<T>> {
    const stepName = key("do", name)
    // SAFETY: The overloads of `WorkflowStep.do` give a function in the second or the third argument.
    const run = (typeof optionsOrRun === "function" ? optionsOrRun : maybeRun) as StepFunction<T> | undefined
    if (typeof run !== "function") throw invalidStep("do", "needs a function as its last argument.")
    const options = resolveWorkflowStepOptions(stepName, typeof optionsOrRun === "function" ? undefined : optionsOrRun)
    const attempt = async (number: number) => await runWorkflowStepAttempt(stepName, options.timeout, run, number, context.signal)
    timedAttempts.add(attempt)
    return await provider.do(stepName, options, attempt)
  }
  return {
    do: runStep,
    async sleep(name, duration) {
      const stepName = key("sleep", name)
      await provider.sleep(stepName, toDuration(stepName, duration))
    },
    async sleepUntil(name, date) {
      const stepName = key("sleepUntil", name)
      const until = toDate(stepName, date)
      if (provider.sleepUntil) return await provider.sleepUntil(stepName, until)
      await provider.sleep(stepName, Math.max(0, until.getTime() - Date.now()))
    },
    async waitForEvent<TPayload>(name: string, options: { timeout?: WorkflowDuration, type?: string } = {}) {
      const stepName = key("waitForEvent", name)
      if (!isRecord(options)) throw invalidStep("waitForEvent", "takes options as an object: `{ type, timeout }`.")
      if (options.type !== undefined && (typeof options.type !== "string" || !options.type)) throw invalidStep("waitForEvent", "needs `type` to be a non-empty string.")
      const timeout = options.timeout === undefined ? undefined : toDuration(stepName, options.timeout)
      if (!provider.waitForEvent) throw unsupportedWorkflowOperation(context.provider, "wait-for-event")
      const event = await provider.waitForEvent(stepName, { ...(options.type ? { type: options.type } : {}), ...(timeout === undefined ? {} : { timeout }) })
      // SAFETY: `TPayload` is the payload type that the caller of `sendEvent()` sends for this event type.
      return event as WorkflowEvent<TPayload> | null
    },
  }
}

/**
 * The step result that says the step threw a `NonRetryableError`. A provider that retries every error, such as
 * OpenWorkflow, ends the step with it, so it does not run the step again. The caller throws the error outside the
 * step, and a replay reads the stored result and throws the same error.
 */
export interface NonRetryableStepResult {
  "~vitehubNonRetryableError": { code?: string, message: string, name: string }
}

export function toNonRetryableStepResult(error: unknown): NonRetryableStepResult | undefined {
  if (!isNonRetryableError(error)) return undefined
  const code: unknown = Reflect.get(error, "code")
  return { "~vitehubNonRetryableError": { ...(typeof code === "string" ? { code } : {}), message: error.message, name: error.name } }
}

export function readNonRetryableStepResult(value: unknown): NonRetryableError | undefined {
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, "~vitehubNonRetryableError")) return undefined
  // SAFETY: Only toNonRetryableStepResult writes this key.
  const { code, message, name } = (value as NonRetryableStepResult)["~vitehubNonRetryableError"]
  const error = new NonRetryableError(message)
  error.name = name
  return code === undefined ? error : Object.assign(error, { code })
}

/**
 * Runs one run of a Workflow Definition on the primitives in `context.step`. Every host calls it from its runner:
 * the inline driver, the Cloudflare `WorkflowEntrypoint`, the OpenWorkflow worker, and the Workflow DevKit entry.
 */
export async function executeWorkflow<TPayload, TResult>(
  context: WorkflowProviderContext<TPayload>,
  definition: WorkflowDefinition<TPayload, TResult>,
): Promise<TResult> {
  const provider = context.step ?? createMemoryWorkflowStep(new Map(), context.signal)
  const withStep = { ...context, step: provider }
  return await runInWorkflowPlace(withStep, definition.concurrency, async () => {
    const step = createWorkflowStep(provider, context)
    if (definition.internalHandler) {
      return await definition.internalHandler({
        ...withStep,
        sleep: async until => typeof until === "object" ? await step.sleepUntil("sleep", until) : await step.sleep("sleep", until),
      })
    }
    return await definition.run({
      id: context.id ?? "",
      name: context.name,
      payload: context.payload,
      timestamp: context.timestamp ?? new Date(),
    }, step)
  })
}

async function toStoredWorkflowResult(value: unknown): Promise<unknown> {
  if (isResponse(value)) return await serializeResponse(value)
  const json = JSON.stringify(value)
  return json === undefined ? undefined : JSON.parse(json)
}

/** Runs the run and returns its result as the JSON value that a host stores. A `Response` becomes a serialized response. */
export async function runSerializedWorkflowHandler<TPayload, TResult>(
  context: WorkflowProviderContext<TPayload>,
  definition: WorkflowDefinition<TPayload, TResult>,
): Promise<unknown> {
  return await toStoredWorkflowResult(await executeWorkflow(context, definition))
}
