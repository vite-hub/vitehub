import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { WorkflowCapabilities, WorkflowDefinition, WorkflowDriver, WorkflowEvent, WorkflowListOptions, WorkflowRun, WorkflowRunList, WorkflowRunSummary } from "../types.ts"

/**
 * The internal contract of one Workflow host: Cloudflare, Vercel, OpenWorkflow or inline. `useWorkflow()` checks the
 * arguments and the payload schema, then calls one driver. A driver has two sides:
 *
 * - Run execution. The host runner calls `executeWorkflow(context, definition)` or `runSerializedWorkflowHandler()` from
 *   `runtime/execute.ts`, with `context.step` set to a `WorkflowProviderStep` (see `types.ts`). ViteHub builds the
 *   `step` of `run(event, step)` on it: `do` with retries and timeout, `sleep`, `sleepUntil` and `waitForEvent`. A host
 *   without native retries calls `runWithWorkflowRetries()` in its `do`.
 * - Client operations, the methods below. Each method throws a ViteHub error. `useWorkflow()` turns a known code into
 *   the `[error, data]` tuple. A method that the host cannot run throws `unsupportedDriverOperation()`, and its flag in
 *   `capabilities` is `false`.
 */
export interface WorkflowRuntimeDriver {
  /** The configured driver. Runs report it as `driver`, also when the host runs them inline. */
  readonly driver: WorkflowDriver
  readonly capabilities: WorkflowCapabilities
  /** Creates one run. When a run with `request.id` exists, returns it and starts nothing. */
  start: <TPayload>(request: WorkflowDriverStartRequest<TPayload>) => Promise<WorkflowRun<TPayload>>
  /** Creates many runs in one call where the host can. Returns the runs in the order of `requests`. */
  startBatch: <TPayload>(requests: Array<WorkflowDriverStartRequest<TPayload>>) => Promise<Array<WorkflowRun<TPayload>>>
  /** Reads a run. A run that the host does not know has `status: "unknown"`. */
  get: (target: WorkflowDriverTarget) => Promise<WorkflowRun>
  /**
   * Gives an event to `step.waitForEvent()`. The host keeps an event that comes before the wait. Throws
   * `WORKFLOW_RUN_NOT_FOUND` for an unknown run and `WORKFLOW_EVENT_NOT_WAITING` when the run ended.
   */
  sendEvent: (target: WorkflowDriverTarget, event: WorkflowEvent) => Promise<void>
  /** Stops a run. A run that ended is returned as it is. */
  cancel: (target: WorkflowDriverTarget) => Promise<WorkflowRun>
  /** Stops a run at its next step boundary. */
  pause: (target: WorkflowDriverTarget) => Promise<WorkflowRun>
  resume: (target: WorkflowDriverTarget) => Promise<WorkflowRun>
  /** Runs the Workflow again from the start, with the same ID and payload, and forgets the stored step results. */
  restart: (target: WorkflowDriverTarget) => Promise<WorkflowRun>
  /** Reads one page of the runs of `target.name`, newest first. `options.limit` is set and checked. */
  list: (target: Omit<WorkflowDriverTarget, "id">, options: WorkflowDriverListOptions) => Promise<WorkflowRunList>
}

/** The options of `list()` after `useWorkflow()` checked them. */
export interface WorkflowDriverListOptions extends WorkflowListOptions {
  limit: number
}

/** The run that a client operation names. */
export interface WorkflowDriverTarget {
  id: string
  name: string
  /** The request event of the caller, such as an H3 event. Cloudflare reads its bindings from it. */
  runtimeEvent: unknown
}

export interface WorkflowDriverStartRequest<TPayload = unknown> extends WorkflowDriverTarget {
  /** `true` when the caller chose `id`. A host without custom IDs rejects it with `WORKFLOW_OPERATION_UNSUPPORTED`. */
  customId: boolean
  definition: WorkflowDefinition<TPayload, unknown>
  /** The payload after the schema checked and changed it. */
  payload: TPayload
  /** The payload as the caller sent it. A host that stores the payload as JSON stores this and checks it again in the run. */
  rawPayload: unknown
  /** The time in milliseconds when a delayed run starts. */
  startAt?: number
}

/** The error of a driver method that the host cannot run. `operation` is the key of its flag in `capabilities`. */
export function unsupportedDriverOperation(capabilities: WorkflowCapabilities, operation: keyof WorkflowCapabilities): never {
  throw unsupportedOperation("WORKFLOW", capabilities, operation)
}

/** The fields of a run that `list()` returns. */
export function toWorkflowRunSummary(run: WorkflowRun): WorkflowRunSummary {
  return {
    ...(run.completedAt ? { completedAt: run.completedAt } : {}),
    ...(run.createdAt ? { createdAt: run.createdAt } : {}),
    driver: run.driver,
    id: run.id,
    ...(run.name ? { name: run.name } : {}),
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    status: run.status,
  }
}

/** `startBatch()` for a host without a batch call: starts the runs one by one. */
export async function startEachWorkflowRun<TPayload>(
  driver: Pick<WorkflowRuntimeDriver, "start">,
  requests: Array<WorkflowDriverStartRequest<TPayload>>,
): Promise<Array<WorkflowRun<TPayload>>> {
  const runs: Array<WorkflowRun<TPayload>> = []
  for (const request of requests) runs.push(await driver.start(request))
  return runs
}

export type { WorkflowConcurrencySlots, WorkflowProviderContext, WorkflowProviderStep, ResolvedWorkflowStepOptions } from "../types.ts"
export { executeWorkflow, runSerializedWorkflowHandler, runWithWorkflowRetries } from "./execute.ts"

/** The `onDispatch` callback of a runtime event. The driver calls it when it hands the run to the host. */
export function resolveDispatchObserver(event: unknown): (() => void) | undefined {
  if (!event || typeof event !== "object") return undefined
  const candidate: unknown = Object.hasOwn(event, "onDispatch") ? Reflect.get(event, "onDispatch") : undefined
  // SAFETY: The runtime event member is callable and takes no provider data.
  return typeof candidate === "function" ? candidate as () => void : undefined
}
