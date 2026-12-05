import { createWorkflowError } from "../errors.ts"

import { deserializeResponse, isSerializedResponse } from "@vite-hub/runtime/internal/response"
import { generatedNativeEntryKey, generatedNativeRootStepKey, workflowStartAtKey } from "./delay.ts"
import { isWorkflowBoundaryError, runWorkflowProviderOperation, safeWorkflowName } from "./provider-operation.ts"
import { toWorkflowRunError } from "./run-error.ts"

import type { WorkflowDefinition, WorkflowProviderContext, WorkflowRun, WorkflowRunError, WorkflowRunStatus, WorkflowRunStep } from "../types.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"

type VercelNativeEntry = object & { [generatedNativeEntryKey]?: boolean, [generatedNativeRootStepKey]?: boolean, workflowId?: string }

/** TODO(U5): replace the `native` entry of the Vercel build, and remove this type with `resumeVercelWorkflowSignal()`. */
export interface WorkflowSignalResult { id: string, provider: "vercel" }

function readNativeEntry(definition: object): VercelNativeEntry | undefined {
  // SAFETY: Only the Vercel build sets `native`, and it sets the Workflow DevKit entry.
  return "native" in definition ? definition.native as VercelNativeEntry | undefined : undefined
}

export interface VercelRun {
  cancel: () => Promise<void>
  completedAt: Promise<Date | undefined>
  createdAt: Promise<Date>
  exists: Promise<boolean>
  returnValue: Promise<unknown>
  runId: string
  startedAt: Promise<Date | undefined>
  status: Promise<string>
  workflowName: Promise<string>
}

export interface VercelStep {
  attempt: number
  completedAt?: Date
  error?: unknown
  startedAt?: Date
  status: string
  stepId: string
  stepName: string
}

export interface VercelWorkflowRuntime {
  getRun: (id: string) => VercelRun
  listSteps: (id: string) => Promise<VercelStep[]>
  resumeHook: (token: string, payload: unknown) => Promise<{ runId: string }>
  start: (handler: (...args: never[]) => unknown, args: unknown[]) => Promise<VercelRun>
}

interface VercelWorkflowApiModule {
  getRun: (id: string) => VercelRun
  resumeHook: VercelWorkflowRuntime["resumeHook"]
  start: VercelWorkflowRuntime["start"]
}

interface VercelWorkflowRuntimeModule {
  getWorld: () => Promise<{
    steps: {
      list: (options: unknown) => Promise<{ cursor?: string | null, data: unknown[], hasMore: boolean }>
    }
  }> | {
    steps: {
      list: (options: unknown) => Promise<{ cursor?: string | null, data: unknown[], hasMore: boolean }>
    }
  }
}

async function loadVercelWorkflowRuntime(): Promise<VercelWorkflowRuntime> {
  // SAFETY: The generated function performs the platform dynamic import and always returns its module promise.
  const importVercelWorkflow = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<unknown>
  const [api, runtime] = await Promise.all([
    importVercelWorkflow("workflow/api"),
    importVercelWorkflow("workflow/runtime"),
  ])
  // SAFETY: workflow/api and workflow/runtime own these module contracts.
  return createVercelWorkflowRuntime(api as VercelWorkflowApiModule, runtime as VercelWorkflowRuntimeModule)
}

const vercelStepPageLimit = 100

function createVercelWorkflowRuntime(api: VercelWorkflowApiModule, runtime: VercelWorkflowRuntimeModule): VercelWorkflowRuntime {
  const { getRun, resumeHook, start } = api
  const { getWorld } = runtime
  return {
    // SAFETY: Vercel's workflow/api module defines getRun with the VercelRun contract normalized below.
    getRun: getRun as (id: string) => VercelRun,
    async listSteps(id) {
      const steps: VercelStep[] = []
      const cursors = new Set<string>()
      let cursor: string | undefined
      do {
        const page = normalizeStepPage(await (await getWorld()).steps.list({
          pagination: { cursor, limit: vercelStepPageLimit, sortOrder: "asc" },
          resolveData: "none",
          runId: id,
        }))
        // SAFETY: normalizeSteps validates every provider step before public use.
        steps.push(...(page.data as VercelStep[]))
        if (!page.hasMore) break
        if (typeof page.cursor !== "string" || !page.cursor || cursors.has(page.cursor)) {
          throw invalidVercelResult("step pagination cursor")
        }
        cursors.add(page.cursor)
        cursor = page.cursor
      } while (cursor)
      return steps
    },
    resumeHook,
    // SAFETY: Vercel's workflow/api module defines start with this runtime contract.
    start: start as VercelWorkflowRuntime["start"],
  }
}

let runtimeLoader: () => Promise<VercelWorkflowRuntime> = loadVercelWorkflowRuntime

export function setVercelWorkflowRuntimeLoader(loader?: () => Promise<VercelWorkflowRuntime>): void {
  runtimeLoader = loader || loadVercelWorkflowRuntime
}

export function setVercelWorkflowRuntimeModules(api: VercelWorkflowApiModule, runtime: VercelWorkflowRuntimeModule): void {
  runtimeLoader = async () => createVercelWorkflowRuntime(api, runtime)
}

async function getVercelWorkflowRuntime(): Promise<VercelWorkflowRuntime> {
  try {
    return await runtimeLoader()
  }
  catch (error) {
    if (isWorkflowBoundaryError(error)) throw error

    throw createWorkflowError({
      cause: error,
      code: "VERCEL_WORKFLOW_SDK_LOAD_FAILED",
      details: { provider: "vercel" },
    })
  }
}

const statusMap: Record<string, WorkflowRunStatus> = {
  cancelled: "cancelled",
  completed: "completed",
  failed: "failed",
  pending: "queued",
  running: "running",
}

function invalidVercelResult(field: string): Error {
  return workflowErrorDiagnostics.WORKFLOW_R0026({ message: `Vercel Workflow provider returned an invalid ${field}.` })
}

function normalizeStepPage(page: unknown): { cursor?: string, data: unknown[], hasMore: boolean } {
  if (typeof page !== "object" || page === null || Array.isArray(page)) throw invalidVercelResult("step page")
  // SAFETY: The object check establishes a provider page record whose members are validated below.
  const value = page as { cursor?: unknown, data?: unknown, hasMore?: unknown }
  const { cursor, data, hasMore } = value
  if (!Array.isArray(data)) throw invalidVercelResult("step page data")
  if (typeof hasMore !== "boolean") throw invalidVercelResult("step page hasMore flag")
  if (cursor !== undefined && cursor !== null && typeof cursor !== "string") throw invalidVercelResult("step page cursor")
  return { ...(cursor === undefined || cursor === null ? {} : { cursor }), data, hasMore }
}

function normalizeStatus(status: unknown): WorkflowRunStatus {
  if (typeof status !== "string") throw invalidVercelResult("status")
  const normalized = status.toLowerCase()
  return Object.hasOwn(statusMap, normalized) ? statusMap[normalized]! : "unknown"
}

function normalizeRunId(id: unknown): string {
  if (typeof id !== "string" || !id) throw invalidVercelResult("run ID")
  return id
}

function normalizeDate(value: unknown, field: string): Date | undefined {
  if (value === undefined) return undefined
  let timestamp: number
  try {
    timestamp = Date.prototype.getTime.call(value as Date)
  }
  catch {
    throw invalidVercelResult(field)
  }
  if (!Number.isFinite(timestamp)) throw invalidVercelResult(field)
  return new Date(timestamp)
}

function normalizeStepError(error: unknown): { code?: string; message: string } | undefined {
  if (error === undefined || error === null) return undefined
  if (error instanceof Error) return { message: error.message }
  if (typeof error === "string") {
    try {
      return normalizeStepError(JSON.parse(error)) || { message: error }
    }
    catch {
      return { message: error }
    }
  }
  if (typeof error === "object" && error) {
    // SAFETY: The object check establishes a provider error record whose members are validated below.
    const value = error as { code?: unknown, error?: unknown, message?: unknown }
    if (typeof value.message === "string") {
      const normalized: { code?: string; message: string } = { message: value.message }
      if (typeof value.code === "string") normalized.code = value.code
      return normalized
    }
    if (value.error !== undefined) return normalizeStepError(value.error)
  }
  return { message: "Workflow step failed." }
}

function normalizeSteps(steps: unknown): WorkflowRunStep[] {
  if (!Array.isArray(steps)) throw invalidVercelResult("step list")

  return steps.map((step) => {
    if (typeof step !== "object" || step === null) throw invalidVercelResult("step")
    // SAFETY: The object check establishes a provider step record whose members are validated below.
    const value = step as Partial<VercelStep>
    if (typeof value.attempt !== "number" || !Number.isFinite(value.attempt)) throw invalidVercelResult("step attempt")
    if (typeof value.stepId !== "string" || !value.stepId) throw invalidVercelResult("step ID")
    if (typeof value.stepName !== "string" || !value.stepName) throw invalidVercelResult("step name")

    return {
      attempt: value.attempt,
      completedAt: normalizeDate(value.completedAt, "step completion date"),
      error: normalizeStepError(value.error),
      id: value.stepId,
      name: value.stepName,
      startedAt: normalizeDate(value.startedAt, "step start date"),
      status: normalizeStatus(value.status),
    }
  })
}

async function readRunIdentity(run: VercelRun): Promise<{ exists: false } | { exists: true, workflowName: string }> {
  const exists = await run.exists
  if (typeof exists !== "boolean") throw invalidVercelResult("existence state")
  if (!exists) return { exists }
  const workflowName = await run.workflowName
  if (typeof workflowName !== "string") throw invalidVercelResult("workflow name")
  return { exists, workflowName }
}

async function readVercelRunError(run: VercelRun): Promise<WorkflowRunError> {
  try {
    await run.returnValue
  }
  catch (error) {
    const cause = typeof error === "object" && error !== null && "name" in error && error.name === "WorkflowRunFailedError" && "cause" in error
      ? error.cause
      : undefined
    return toWorkflowRunError(cause ?? error)
  }
  return toWorkflowRunError(undefined)
}

function getNativeWorkflowName<TPayload, TResult>(name: string, definition: WorkflowDefinition<TPayload, TResult>): string {
  const workflowName = readNativeEntry(definition)?.workflowId
  if (!workflowName) {
    throw createWorkflowError({
      code: "WORKFLOW_NATIVE_ENTRY_INVALID",
      details: { ...(safeWorkflowName(name) ? { name } : {}), provider: "vercel" },
    })
  }
  return workflowName
}

export async function inspectVercelWorkflowRun<TPayload = unknown, TResult = unknown>(name: string, definition: WorkflowDefinition<TPayload, TResult>, id: string, payload?: TPayload): Promise<WorkflowRun<TPayload, TResult>> {
  const runtime = await getVercelWorkflowRuntime()
  const run = await runWorkflowProviderOperation("vercel", "get-run", () => runtime.getRun(id))
  const identity = await runWorkflowProviderOperation("vercel", "get-run", () => readRunIdentity(run))
  if (!identity.exists || identity.workflowName !== getNativeWorkflowName(name, definition)) {
    return { id, provider: "vercel", status: "unknown" }
  }

  const [snapshot, steps] = await Promise.all([
    runWorkflowProviderOperation("vercel", "get-run", async () => {
      const [status, createdAt, startedAt, completedAt] = await Promise.all([
        run.status,
        run.createdAt,
        run.startedAt,
        run.completedAt,
      ])
      return {
        completedAt: normalizeDate(completedAt, "completion date"),
        createdAt: normalizeDate(createdAt, "creation date"),
        startedAt: normalizeDate(startedAt, "start date"),
        status: normalizeStatus(status),
      }
    }),
    runWorkflowProviderOperation("vercel", "list-steps", async () => normalizeSteps(await runtime.listSteps(id))),
  ])
  const output = snapshot.status === "completed"
    ? await runWorkflowProviderOperation("vercel", "get-run", () => run.returnValue)
    : undefined
  const result = (readNativeEntry(definition)?.[generatedNativeRootStepKey] === true && isSerializedResponse(output)
    ? deserializeResponse(output)
    // SAFETY: A completed run's return value has the Workflow definition's declared result contract.
    : output) as TResult | undefined
  const error = snapshot.status === "failed" ? await readVercelRunError(run) : undefined
  return {
    completedAt: snapshot.completedAt,
    createdAt: snapshot.createdAt,
    ...(error ? { error } : {}),
    id,
    metadata: { workflow: name },
    payload,
    provider: "vercel",
    result,
    startedAt: snapshot.startedAt,
    status: snapshot.status,
    steps,
  }
}

export async function startVercelWorkflow<TPayload = unknown, TResult = unknown>(
  name: string,
  definition: WorkflowDefinition<TPayload, TResult>,
  payload?: TPayload,
  observeSettlement?: (promise: PromiseLike<unknown>) => void,
  onDispatch?: () => void,
  startAt?: number,
): Promise<WorkflowRun<TPayload, TResult>> {
  const native = readNativeEntry(definition)
  if (!native) {
    throw createWorkflowError({
      code: "WORKFLOW_NATIVE_ENTRY_REQUIRED",
      details: { ...(safeWorkflowName(name) ? { name } : {}), provider: "vercel" },
    })
  }
  if (startAt !== undefined && native[generatedNativeEntryKey] !== true) {
    throw createWorkflowError({ code: "WORKFLOW_OPERATION_UNSUPPORTED", details: { operation: "delay", provider: "vercel" } })
  }
  const context: WorkflowProviderContext<TPayload> & { [workflowStartAtKey]?: number } = {
    name,
    // SAFETY: The optional payload belongs to this Workflow definition's payload contract.
    payload: payload as TPayload,
    provider: "vercel",
    ...(startAt === undefined ? {} : { [workflowStartAtKey]: startAt }),
  }
  const runtime = await getVercelWorkflowRuntime()
  onDispatch?.()
  const { id, run } = await runWorkflowProviderOperation("vercel", "start", async () => {
    // SAFETY: Vercel's native transform produces the handler signature accepted by runtime.start.
    const run = await runtime.start(native as never, [context])
    return { id: normalizeRunId(run.runId), run }
  })
  observeSettlement?.(Promise.resolve(run.returnValue).then(() => undefined, () => undefined))
  return {
    id,
    metadata: { workflow: name },
    payload,
    provider: "vercel",
    status: "queued",
  }
}

export async function cancelVercelWorkflow<TPayload = unknown, TResult = unknown>(name: string, definition: WorkflowDefinition<TPayload, TResult>, id: string): Promise<WorkflowRun<TPayload, TResult>> {
  const runtime = await getVercelWorkflowRuntime()
  const run = await runWorkflowProviderOperation("vercel", "get-run", () => runtime.getRun(id))
  const identity = await runWorkflowProviderOperation("vercel", "get-run", () => readRunIdentity(run))
  if (!identity.exists || identity.workflowName !== getNativeWorkflowName(name, definition)) {
    return { id, provider: "vercel", status: "unknown" }
  }
  await runWorkflowProviderOperation("vercel", "cancel", () => run.cancel())
  return await inspectVercelWorkflowRun<TPayload, TResult>(name, definition, id)
}

export async function resumeVercelWorkflowSignal(token: string, payload: unknown): Promise<WorkflowSignalResult> {
  const runtime = await getVercelWorkflowRuntime()
  const id = await runWorkflowProviderOperation("vercel", "resume-signal", async () => {
    const hook = await runtime.resumeHook(token, payload)
    return normalizeRunId(hook.runId)
  })
  return { id, provider: "vercel" }
}
