import { resolveWaitUntil } from "@vite-hub/internal/runtime/cloudflare-env"
import { randomId } from "@vite-hub/internal/runtime/random"
import { logStartedWork } from "@vite-hub/internal/runtime/request-log"
import { getViteHubErrorShape, isRuntimeDiagnostic, toResultError } from "@vite-hub/runtime"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { normalizeWorkflowOptions } from "../config.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { createWorkflowError, unsupportedWorkflowOperation } from "../errors.ts"

import { resolveWorkflowStartAt } from "./delay.ts"
import { getWorkflowCapabilities, getWorkflowRuntimeDriver } from "./drivers.ts"
import { validateWorkflowPayload } from "./payload.ts"
import { safeWorkflowName } from "./provider-operation.ts"
import { getWorkflowRequestEvent, getWorkflowRuntimeConfig, getWorkflowRuntimeEvent, loadWorkflowDefinition, runWithWorkflowRuntimeEvent } from "./state.ts"
import { getWorkflowTestRun, listWorkflowTestRuns, recordWorkflowTestRun } from "./test-client.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { Diagnostic } from "nostics"
import type { WorkflowProviderFailure } from "../errors.ts"
import type { ResolvedWorkflowOptions, WorkflowBatchItem, WorkflowBatchResult, WorkflowClient, WorkflowDefinition, WorkflowListOptions, WorkflowName, WorkflowPayload, WorkflowRegistry, WorkflowResultErrorCode, WorkflowRun, WorkflowRunList, WorkflowStartOptions } from "../types.ts"
import type { WorkflowDriverListOptions, WorkflowDriverStartRequest, WorkflowDriverTarget, WorkflowRuntimeDriver } from "./driver.ts"

const resultErrorCodes: ReadonlySet<string> = new Set<WorkflowResultErrorCode>([
  "RUNTIME_DURATION_INVALID",
  "WORKFLOW_EVENT_INVALID",
  "WORKFLOW_EVENT_NOT_WAITING",
  "WORKFLOW_LIST_OPTIONS_INVALID",
  "WORKFLOW_OPERATION_UNSUPPORTED",
  "WORKFLOW_PAYLOAD_INVALID",
  "WORKFLOW_PROVIDER_OPERATION_FAILED",
  "WORKFLOW_RUN_ID_INVALID",
  "WORKFLOW_RUN_ID_UNSUPPORTED",
  "WORKFLOW_RUN_NOT_FOUND",
  "WORKFLOW_START_DELAY_INVALID",
])

function resultError(diagnostic: Diagnostic<unknown>): ResultError<WorkflowResultErrorCode> {
  // SAFETY: Each caller passes a catalog error whose code is one of WorkflowResultErrorCode.
  return toResultError(diagnostic) as ResultError<WorkflowResultErrorCode>
}

function toWorkflowResultError(error: unknown): ResultError<WorkflowResultErrorCode> {
  if (isRuntimeDiagnostic(error) && resultErrorCodes.has(error.code)) return resultError(error)
  const shape = getViteHubErrorShape(error)
  if (!shape || !resultErrorCodes.has(shape.code)) throw error
  const cause: unknown = error instanceof Error ? error.cause : undefined
  // SAFETY: createWorkflowError gives each of these codes the details of its WorkflowErrorDetails branch.
  const details = (shape.details ?? {}) as Partial<WorkflowProviderFailure> & { operation: string, provider: string }
  if (shape.code === "WORKFLOW_PROVIDER_OPERATION_FAILED") {
    return resultError(workflowErrorDiagnostics.WORKFLOW_PROVIDER_OPERATION_FAILED({ ...details, cause }))
  }
  if (shape.code === "WORKFLOW_RUN_ID_UNSUPPORTED") {
    return resultError(workflowErrorDiagnostics.WORKFLOW_RUN_ID_UNSUPPORTED({ ...(details.provider ? { provider: details.provider } : {}), cause }))
  }
  return resultError(workflowErrorDiagnostics.WORKFLOW_OPERATION_UNSUPPORTED({ cause, operation: details.operation, provider: details.provider }))
}

async function toWorkflowResult<T>(run: () => Promise<T>): Promise<Result<T, WorkflowResultErrorCode>> {
  try {
    return [undefined, await run()]
  }
  catch (error) {
    return [toWorkflowResultError(error), undefined]
  }
}

function getActiveWorkflowConfig(): ResolvedWorkflowOptions {
  const config = getWorkflowRuntimeConfig()
  if (config === false) throw createWorkflowError({ code: "WORKFLOW_DISABLED" })
  return config || normalizeWorkflowOptions(undefined, { hosting: "vercel" })!
}

async function loadRequiredWorkflowDefinition(name: string): Promise<WorkflowDefinition> {
  const definition = await loadWorkflowDefinition(name)
  if (definition) return definition
  throw createWorkflowError({ code: "WORKFLOW_DEFINITION_NOT_FOUND", details: safeWorkflowName(name) ? { name } : undefined })
}

/** A run id that every host accepts: a letter, a digit, or `_`, then letters, digits, `-`, and `_`, up to 100 characters. */
const runIdPattern = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/

async function prepareStart(
  driver: WorkflowRuntimeDriver,
  name: string,
  definition: WorkflowDefinition,
  payload: unknown,
  options: WorkflowStartOptions = {},
  runtimeEvent: unknown,
): Promise<WorkflowDriverStartRequest> {
  const customId = options.id !== undefined
  if (customId && !driver.capabilities.customId) {
    throw createWorkflowError({ code: "WORKFLOW_RUN_ID_UNSUPPORTED", details: { ...(safeWorkflowName(name) ? { name } : {}), provider: driver.provider } })
  }
  if (customId && (typeof options.id !== "string" || !runIdPattern.test(options.id))) throw workflowErrorDiagnostics.WORKFLOW_RUN_ID_INVALID({ id: String(options.id) })
  const startAt = resolveWorkflowStartAt(options.delay)
  if (startAt !== undefined && !driver.capabilities.delay) throw unsupportedWorkflowOperation(driver.provider, "delay")
  return {
    customId,
    definition,
    id: customId ? options.id! : randomId("wrun"),
    name,
    payload: await validateWorkflowPayload(name, definition.schema, payload),
    rawPayload: payload,
    runtimeEvent,
    ...(startAt === undefined ? {} : { startAt }),
  }
}

async function startOne(name: string, payload: unknown, options: WorkflowStartOptions | undefined, deferred: boolean): Promise<WorkflowRun> {
  const config = getActiveWorkflowConfig()
  const definition = await loadRequiredWorkflowDefinition(name)
  const runtimeEvent = getWorkflowRuntimeEvent()
  const driver = getWorkflowRuntimeDriver(config, name, runtimeEvent, definition)
  const request = await prepareStart(driver, name, definition, payload, options, runtimeEvent)
  const test = getViteHubTestMode()
  const run = test ? recordWorkflowTestRun(test, config.driver, { deferred, id: request.id, name, payload: request.payload }) : await driver.start(request)
  if (!deferred) logStartedWork(getWorkflowRequestEvent(), "workflow", { count: "started", ids: "runIds" }, [run.id])
  return run
}

async function startMany(name: string, items: Array<WorkflowBatchItem<unknown>>): Promise<WorkflowBatchResult> {
  const config = getActiveWorkflowConfig()
  const definition = await loadRequiredWorkflowDefinition(name)
  const runtimeEvent = getWorkflowRuntimeEvent()
  const driver = getWorkflowRuntimeDriver(config, name, runtimeEvent, definition)
  if (!driver.capabilities.startBatch) throw unsupportedWorkflowOperation(driver.provider, "start-batch")
  const requests: WorkflowDriverStartRequest[] = []
  const errors: WorkflowBatchResult["errors"] = []
  for (const [index, item] of items.entries()) {
    try {
      requests.push(await prepareStart(driver, name, definition, item?.payload, item, runtimeEvent))
    }
    catch (error) {
      const failure = toWorkflowResultError(error)
      errors.push({ code: failure.code, index, message: failure.message })
    }
  }
  const test = getViteHubTestMode()
  const created = test
    ? requests.map(({ id, payload }) => recordWorkflowTestRun(test, config.driver, { deferred: false, id, name, payload }))
    : requests.length ? await driver.startBatch(requests) : []
  logStartedWork(getWorkflowRequestEvent(), "workflow", { count: "started", ids: "runIds" }, created.map(run => run.id))
  return { created, errors }
}

type WorkflowOperation = "cancel" | "get" | "pause" | "restart" | "resume"

async function operate(name: string, id: string, operation: WorkflowOperation): Promise<WorkflowRun> {
  const config = getActiveWorkflowConfig()
  if (operation !== "get") await loadRequiredWorkflowDefinition(name)
  const test = getViteHubTestMode()
  if (test) return getWorkflowTestRun(test, config.driver, name, id, operation === "cancel")
  const target: WorkflowDriverTarget = { id, name, runtimeEvent: getWorkflowRuntimeEvent() }
  return await getWorkflowRuntimeDriver(config, name, target.runtimeEvent)[operation](target)
}

async function sendEvent(name: string, id: string, event: { payload?: unknown, type: string }): Promise<{ id: string }> {
  const config = getActiveWorkflowConfig()
  await loadRequiredWorkflowDefinition(name)
  if (typeof event?.type !== "string" || event.type === "") throw workflowErrorDiagnostics.WORKFLOW_EVENT_INVALID({ type: JSON.stringify(event?.type) ?? String(event?.type) })
  const test = getViteHubTestMode()
  if (test) {
    if (getWorkflowTestRun(test, config.driver, name, id).status === "unknown") throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: id })
    return { id }
  }
  const target: WorkflowDriverTarget = { id, name, runtimeEvent: getWorkflowRuntimeEvent() }
  await getWorkflowRuntimeDriver(config, name, target.runtimeEvent).sendEvent(target, { payload: event.payload, timestamp: new Date(), type: event.type })
  return { id }
}

const listStatuses: ReadonlySet<unknown> = new Set(["queued", "running", "waiting", "paused", "completed", "failed", "cancelled"])

function invalidListOption(option: string, value: unknown): Error {
  return workflowErrorDiagnostics.WORKFLOW_LIST_OPTIONS_INVALID({ option, value: JSON.stringify(value) ?? String(value) })
}

function resolveListOptions(options: WorkflowListOptions = {}): WorkflowDriverListOptions {
  const { cursor, limit = 20, status } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalidListOption("limit", limit)
  if (status !== undefined && !listStatuses.has(status)) throw invalidListOption("status", status)
  if (cursor !== undefined && (typeof cursor !== "string" || cursor === "")) throw invalidListOption("cursor", cursor)
  return { ...(cursor === undefined ? {} : { cursor }), limit, ...(status === undefined ? {} : { status }) }
}

async function list(name: string, options: WorkflowListOptions | undefined): Promise<WorkflowRunList> {
  const config = getActiveWorkflowConfig()
  await loadRequiredWorkflowDefinition(name)
  const resolved = resolveListOptions(options)
  const test = getViteHubTestMode()
  if (test) return listWorkflowTestRuns(test, config.driver, name, resolved)
  const runtimeEvent = getWorkflowRuntimeEvent()
  return await getWorkflowRuntimeDriver(config, name, runtimeEvent).list({ name, runtimeEvent }, resolved)
}

function deferWorkflowStart(name: string, start: () => Promise<unknown>): void {
  const request = getWorkflowRuntimeEvent()
  const promise = runWithWorkflowRuntimeEvent(request, start).then(() => undefined, (error: unknown) => {
    console.error(`[vitehub] Deferred Workflow start failed for "${name}"`, error)
  })
  resolveWaitUntil(request)?.(promise)
}

function createWorkflowClient<TName extends WorkflowName>(name: TName): WorkflowClient<WorkflowPayload<TName>, RegistryResult<TName>> {
  type Client = WorkflowClient<WorkflowPayload<TName>, RegistryResult<TName>>
  const run = (operation: WorkflowOperation) => async (id: string) => await toWorkflowResult(() => operate(name, id, operation))
  const client = {
    get capabilities() {
      return getWorkflowCapabilities(getActiveWorkflowConfig(), name, getWorkflowRuntimeEvent())
    },
    cancel: run("cancel"),
    defer: (payload?: unknown, options?: WorkflowStartOptions) => deferWorkflowStart(name, async () => await startOne(name, payload, options, true)),
    get: run("get"),
    list: async (options?: WorkflowListOptions) => await toWorkflowResult(() => list(name, options)),
    name,
    pause: run("pause"),
    restart: run("restart"),
    resume: run("resume"),
    sendEvent: async (id: string, event: { payload?: unknown, type: string }) => await toWorkflowResult(() => sendEvent(name, id, event)),
    start: async (payload?: unknown, options?: WorkflowStartOptions) => await toWorkflowResult(() => startOne(name, payload, options, false)),
    startBatch: async (items: Array<WorkflowBatchItem<unknown>>) => await toWorkflowResult(() => startMany(name, items)),
  }
  // SAFETY: Each method returns runs of this Workflow, whose payload and result types `Client` names.
  return client as unknown as Client
}

type RegistryResult<TName extends string> = TName extends keyof WorkflowRegistry
  ? WorkflowRegistry[TName] extends { run: (...args: never[]) => infer TResult } ? Awaited<TResult> : unknown
  : unknown

/**
 * The client of one Workflow. The name, the payload and the result types come from `WorkflowRegistry`, which ViteHub
 * writes to `.vitehub/workflow.d.ts`. Each method returns `[error, data]`: a known failure, such as a payload that the
 * schema rejects, is `error`. Config errors, such as an unknown Workflow name, throw.
 *
 * ```ts
 * const [error, run] = await useWorkflow("onboarding").start({ email })
 * ```
 */
export function useWorkflow<TName extends WorkflowName>(name: TName): WorkflowClient<WorkflowPayload<TName>, RegistryResult<TName>> {
  if (!name || typeof name !== "string") throw workflowErrorDiagnostics.WORKFLOW_R0011({ message: "`useWorkflow()` requires a Workflow name." })
  return createWorkflowClient(name)
}
