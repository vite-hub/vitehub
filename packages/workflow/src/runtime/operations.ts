import { redactInspectionText, redactInspectionValue } from "@vite-hub/internal/inspect"
import { isRecord } from "@vite-hub/internal/object"

import { deserializeResponse, isSerializedResponse } from "@vite-hub/runtime/internal/response"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { resolveWorkflowOperationSupport } from "../results.ts"
import { useWorkflow } from "./client.ts"
import { unsupportedWorkflowOperation } from "../errors.ts"
import { getWorkflowDevRecorder, workflowDevRunLimit } from "./dev-recorder.ts"
import { cancelOpenWorkflowRun, findOpenWorkflowRuns, getOpenWorkflowRun, listOpenWorkflowRuns } from "./openworkflow.ts"
import { toWorkflowRunError } from "./run-error.ts"
import { getInlineWorkflowDefinitions, getWorkflowRuntimeConfig, getWorkflowRuntimeRegistry } from "./state.ts"

import type { WorkflowOperationName, WorkflowRunResult, WorkflowRunsClearResult, WorkflowRunsListResult, WorkflowRunsListStatus, WorkflowRunStepView, WorkflowRunView, WorkflowSignalResult } from "../results.ts"
import type { ResolvedWorkflowOptions, WorkflowRun } from "../types.ts"
import type { WorkflowDevRecorder, WorkflowDevRunRecord } from "./dev-recorder.ts"

export type { WorkflowRunResult, WorkflowRunsClearResult, WorkflowRunsListResult, WorkflowRunView, WorkflowSignalResult }

const maxRememberedRuns = 1024

const operationStatus: Readonly<Record<string, number>> = {
  VERCEL_WORKFLOW_SDK_LOAD_FAILED: 501,
  WORKFLOW_DEFINITION_NOT_FOUND: 404,
  WORKFLOW_DISABLED: 409,
  WORKFLOW_NATIVE_ENTRY_INVALID: 501,
  WORKFLOW_NATIVE_ENTRY_REQUIRED: 501,
  WORKFLOW_OPERATION_FAILED: 500,
  WORKFLOW_OPERATION_UNSUPPORTED: 501,
  WORKFLOW_PROVIDER_OPERATION_FAILED: 502,
  WORKFLOW_REGISTRY_MISSING: 409,
  WORKFLOW_RUN_AMBIGUOUS: 400,
  WORKFLOW_RUN_UNKNOWN: 400,
  WORKFLOW_RUNS_UNAVAILABLE: 409,
  WORKFLOW_SIGNAL_NOT_WAITING: 409,
  WORKFLOW_SIGNAL_TOKEN_INVALID: 400,
}

function failure<TError extends Error>(error: TError, message = error.message): TError {
  return Object.defineProperties(error, {
    status: { configurable: true, enumerable: false, value: operationStatus[errorCode(error) ?? ""] ?? 500, writable: true },
    statusMessage: { configurable: true, enumerable: false, value: redactInspectionText(message), writable: true },
  })
}

function hasStatus(error: unknown): error is Error {
  return error instanceof Error && typeof Reflect.get(error, "status") === "number" && typeof Reflect.get(error, "code") === "string"
}

function isResponse(value: unknown): value is Response {
  if (typeof value !== "object" || value === null) return false
  // SAFETY: each field is checked before the value is narrowed.
  const response = value as { bodyUsed?: unknown, clone?: unknown, headers?: { get?: unknown } | null, status?: unknown, text?: unknown }
  return typeof response.status === "number"
    && typeof response.headers?.get === "function"
    && typeof response.bodyUsed === "boolean"
    && typeof response.clone === "function"
    && typeof response.text === "function"
}

function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString()
  if (value instanceof Error) return serializeError(value)
  if (isResponse(value)) return { response: { status: value.status, statusText: value.statusText } }
  return value
}

function toJsonValue(value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    const text = JSON.stringify(value, jsonReplacer)
    return text === undefined ? undefined : redactInspectionValue(JSON.parse(text))
  }
  catch {
    return "[unserializable]"
  }
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return
  const code = Reflect.get(error, "code")
  return typeof code === "string" ? code : undefined
}

function serializeError(error: Error): { code?: string, message: string, name?: string } {
  const code = errorCode(error)
  return {
    ...(code ? { code } : {}),
    message: redactInspectionText(error.message),
    ...(error.name && error.name !== "Error" ? { name: error.name } : {}),
  }
}

function toIsoDate(value: unknown): string | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  return typeof value === "string" ? value : undefined
}

function isErrorLike(value: unknown): value is Error {
  return value instanceof Error || (isRecord(value) && typeof value.message === "string")
}

async function readResult(result: unknown): Promise<unknown> {
  if (!isResponse(result)) return result
  const text = await result.clone().text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  }
  catch {
    return text
  }
}

/**
 * Converts a runtime Workflow run to JSON data. The view omits the start
 * payload and redacts credentials in the metadata, result, and error message.
 */
export async function toWorkflowRunView(run: WorkflowRun<unknown, unknown>, workflow: string): Promise<WorkflowRunView> {
  const createdAt = toIsoDate(run.createdAt)
  const startedAt = toIsoDate(run.startedAt)
  const completedAt = toIsoDate(run.completedAt)
  const error = run.error ? { ...run.error, message: redactInspectionText(run.error.message) } : undefined
  const metadata = toJsonValue(run.metadata)
  const result = toJsonValue(await readResult(run.result))
  return {
    ...(completedAt ? { completedAt } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(error ? { error } : {}),
    id: run.id,
    ...(metadata === undefined ? {} : { metadata }),
    provider: run.provider,
    ...(result === undefined ? {} : { result }),
    ...(startedAt ? { startedAt } : {}),
    status: run.status,
    workflow,
  }
}

function runtimeFailure(operation: WorkflowOperationName, provider: string, error: unknown): Error {
  if (hasStatus(error)) return error
  const code = errorCode(error)
  if (code === "WORKFLOW_OPERATION_UNSUPPORTED") return failure(workflowErrorDiagnostics.WORKFLOW_OPERATION_UNSUPPORTED({ cause: error, operation, provider }))
  if (code === "WORKFLOW_DISABLED") return failure(workflowErrorDiagnostics.WORKFLOW_DISABLED({ cause: error }))
  if (code === "WORKFLOW_DEFINITION_NOT_FOUND") return failure(workflowErrorDiagnostics.WORKFLOW_DEFINITION_NOT_FOUND({ cause: error }))
  if (error instanceof Error && (code === "VERCEL_WORKFLOW_SDK_LOAD_FAILED" || code === "WORKFLOW_NATIVE_ENTRY_INVALID" || code === "WORKFLOW_NATIVE_ENTRY_REQUIRED")) {
    return failure(error, `workflow ${operation} needs the Vercel Workflow DevKit runtime, which the runtime could not load.`)
  }
  if (error instanceof Error && code === "WORKFLOW_PROVIDER_OPERATION_FAILED") {
    const reason = error.cause instanceof Error && error.cause.message ? ` ${error.cause.message}` : ""
    return failure(error, `workflow ${operation} failed in the ${provider} provider.${reason}`)
  }
  if (error instanceof Error && code) return failure(error)
  const message = error instanceof Error ? error.message : String(error)
  return failure(workflowErrorDiagnostics.WORKFLOW_OPERATION_FAILED({ cause: error }), message || "The Workflow operation failed.")
}

function startableWorkflows(): string[] {
  return [...new Set([...Object.keys(getWorkflowRuntimeRegistry() ?? {}), ...getInlineWorkflowDefinitions().keys()])].sort()
}

const startedRuns = new Map<string, string>()

function rememberRun(id: string, workflow: string): void {
  startedRuns.delete(id)
  startedRuns.set(id, workflow)
  if (startedRuns.size > maxRememberedRuns) {
    const oldest = startedRuns.keys().next().value
    if (oldest !== undefined) startedRuns.delete(oldest)
  }
}

export interface WorkflowOperationInputs {
  cancel: { runId: string, workflow?: string }
  get: { runId: string, workflow?: string }
  resume: { payload?: unknown, token: string }
  start: { payload?: unknown, workflow: string }
}

export interface WorkflowOperationResults {
  cancel: WorkflowRunResult
  get: WorkflowRunResult
  resume: WorkflowSignalResult
  start: WorkflowRunResult
}

/**
 * Runs one Workflow operation in the runtime of the app, so it uses the same Workflow state and registry as the app.
 * It redacts credentials in run data and error messages. Failures are catalog errors with an HTTP `status`.
 *
 * TODO(U7): replace `workflow.resume` with a `workflow.sendEvent` operation. Signal tokens were removed.
 */
export async function runWorkflowOperation<Name extends WorkflowOperationName>(operation: Name, input: WorkflowOperationInputs[Name]): Promise<WorkflowOperationResults[Name]> {
  const runtimeConfig = getWorkflowRuntimeConfig()
  if (runtimeConfig === false) {
    throw failure(workflowErrorDiagnostics.WORKFLOW_DISABLED())
  }
  const provider = runtimeConfig?.driver ?? "vercel"
  const support = resolveWorkflowOperationSupport(provider)[operation]
  if (!support.supported) {
    throw failure(workflowErrorDiagnostics.WORKFLOW_OPERATION_UNSUPPORTED({ note: support.note, operation, provider }))
  }
  try {
    // SAFETY: Each branch narrows the generic `Name` by hand, so the result type is the one of the branch.
    return await run(operation, input) as WorkflowOperationResults[Name]
  }
  catch (error) {
    throw runtimeFailure(operation, provider, error)
  }
}

async function run(operation: WorkflowOperationName, input: WorkflowOperationInputs[WorkflowOperationName]): Promise<WorkflowRunResult | WorkflowSignalResult> {
  if (operation === "start") {
    const { payload, workflow } = input as WorkflowOperationInputs["start"]
    const workflows = startableWorkflows()
    if (!workflows.includes(workflow)) {
      if (!getWorkflowRuntimeRegistry()) {
        throw failure(workflowErrorDiagnostics.WORKFLOW_REGISTRY_MISSING({ workflow }))
      }
      const available = workflows.length ? ` Available Workflows: ${workflows.join(", ")}.` : " The Workflow registry of the runtime is empty."
      throw failure(workflowErrorDiagnostics.WORKFLOW_DEFINITION_NOT_FOUND({ available, workflow }))
    }
    const [error, started] = await useWorkflow(workflow).start(payload)
    if (error) throw error
    rememberRun(started.id, workflow)
    return { run: await toWorkflowRunView(started, workflow) }
  }
  if (operation === "resume") {
    throw unsupportedWorkflowOperation((getWorkflowRuntimeConfig() || undefined)?.driver ?? "vercel", "resume-signal")
  }
  const { runId, workflow: named } = input as WorkflowOperationInputs["get"]
  const config = getWorkflowRuntimeConfig()
  if (config && config.driver === "openworkflow" && !getViteHubTestMode()) {
    return await inspectOpenWorkflowRun(config, operation, runId, named)
  }
  if (operation === "get") {
    const recorded = inlineRunMatches(runId, named)
    requireUnambiguousRun(runId, recorded)
    const [record] = recorded
    if (record) return await inspectRecordedRun(record)
  }
  return await inspectRuntimeRun(operation, runId, named, false)
}

function inlineRunMatches(runId: string, name: string | undefined): WorkflowDevRunRecord[] {
  return getWorkflowDevRecorder()?.list().filter(record => record.id === runId && (name === undefined || record.workflow === name)) ?? []
}

function requireUnambiguousRun(runId: string, matches: ReadonlyArray<{ workflow: string }>): void {
  if (matches.length > 1) {
    throw failure(workflowErrorDiagnostics.WORKFLOW_RUN_AMBIGUOUS({ id: runId, workflows: matches.map(match => match.workflow).join(", ") }))
  }
}

async function inspectRecordedRun(record: WorkflowDevRunRecord): Promise<WorkflowRunResult> {
  return { run: { ...await toWorkflowRunView(devRunView(record), record.workflow), steps: record.steps.map(stepView) } }
}

async function inspectOpenWorkflowRun(config: ResolvedWorkflowOptions, operation: "get" | "cancel", runId: string, name: string | undefined): Promise<WorkflowRunResult> {
  const stored = await findOpenWorkflowRuns(config, runId, name)
  const recorded = inlineRunMatches(runId, name)
  requireUnambiguousRun(runId, [...stored, ...recorded])
  const [run] = stored
  if (run) {
    const inspect = operation === "get" ? getOpenWorkflowRun : cancelOpenWorkflowRun
    return { run: await toWorkflowRunView(await inspect(config, run.workflow, run.id, "provider-id"), run.workflow) }
  }
  const [record] = recorded
  if (record) {
    if (operation === "get") return await inspectRecordedRun(record)
    throw failure(workflowErrorDiagnostics.WORKFLOW_OPERATION_UNSUPPORTED({ operation: "cancellation", provider: "openworkflow" }))
  }
  return await inspectRuntimeRun(operation, runId, name, true)
}

async function inspectRuntimeRun(operation: "get" | "cancel", runId: string, name: string | undefined, stored: boolean): Promise<WorkflowRunResult> {
  const workflow = name ?? startedRuns.get(runId)
  if (!workflow) {
    throw failure(workflowErrorDiagnostics.WORKFLOW_RUN_UNKNOWN({ operation, runId, stored }))
  }
  const client = useWorkflow(workflow)
  const [error, found] = operation === "get" ? await client.get(runId) : await client.cancel(runId)
  if (error) throw error
  return { run: await toWorkflowRunView(found, workflow) }
}

export interface WorkflowRunsListInput {
  limit?: number
  status?: WorkflowRunsListStatus
  workflow?: string
}

function devRecorder(): WorkflowDevRecorder {
  if (getWorkflowRuntimeConfig() === false) {
    throw failure(workflowErrorDiagnostics.WORKFLOW_DISABLED())
  }
  const recorder = getWorkflowDevRecorder()
  if (!recorder) {
    throw failure(workflowErrorDiagnostics.WORKFLOW_RUNS_UNAVAILABLE())
  }
  return recorder
}

function devRunView(record: WorkflowDevRunRecord): WorkflowRun<unknown, unknown> {
  return {
    ...(record.completedAt ? { completedAt: record.completedAt } : {}),
    createdAt: record.createdAt,
    id: record.id,
    ...(record.status === "failed" ? { error: toWorkflowRunError(record.error) } : {}),
    provider: record.provider,
    ...(record.status === "completed" ? { result: isSerializedResponse(record.result) ? deserializeResponse(record.result) : record.result } : {}),
    ...(record.startedAt ? { startedAt: record.startedAt } : {}),
    status: record.status,
  }
}

function stepView(step: WorkflowDevRunRecord["steps"][number]): WorkflowRunStepView {
  const output = step.status === "completed" ? toJsonValue(step.output) : undefined
  return {
    ...(step.completedAt ? { completedAt: step.completedAt.toISOString() } : {}),
    ...(step.status === "failed" ? { error: isErrorLike(step.error) ? serializeError(step.error) : { message: redactInspectionText(String(step.error)) } } : {}),
    name: step.name,
    ...(output === undefined ? {} : { output }),
    startedAt: step.startedAt.toISOString(),
    status: step.status,
  }
}

type WorkflowRunListView = WorkflowRunsListResult["runs"][number]

async function recordedRunViews(recorder: WorkflowDevRecorder, input: WorkflowRunsListInput, limit: number): Promise<WorkflowRunListView[]> {
  const records = recorder.list()
    .filter(record => (input.workflow === undefined || record.workflow === input.workflow) && (input.status === undefined || record.status === input.status))
    .slice(0, limit)
  return await Promise.all(records.map(async record => ({ ...await toWorkflowRunView(devRunView(record), record.workflow), stepCount: record.steps.length })))
}

/**
 * Lists Workflow runs, newest first: the runs that OpenWorkflow stores, and the inline runs that `vite dev` recorded.
 * Other providers keep no history that ViteHub can read, so only `vite dev` lists their inline runs.
 */
export async function listWorkflowRuns(input: WorkflowRunsListInput): Promise<WorkflowRunsListResult> {
  const config = getWorkflowRuntimeConfig()
  const limit = input.limit ?? workflowDevRunLimit
  if (!config || config.driver !== "openworkflow") {
    return { runs: await recordedRunViews(devRecorder(), input, limit) }
  }
  const recorder = getWorkflowDevRecorder()
  const [stored, recorded] = await Promise.all([
    listOpenWorkflowRuns(config, { limit, ...(input.status ? { status: input.status } : {}), ...(input.workflow ? { workflow: input.workflow } : {}) }),
    recorder ? recordedRunViews(recorder, input, limit) : [],
  ])
  const storedViews = await Promise.all(stored.map(async ({ run, stepCount, workflow }) => ({ ...await toWorkflowRunView(run, workflow), stepCount })))
  const runs = [...storedViews, ...recorded]
    .sort((left, right) => (right.createdAt ?? "").localeCompare(left.createdAt ?? ""))
    .slice(0, limit)
  return { runs }
}

/** Removes the runs that `vite dev` recorded. A run that is still active finishes but is not listed again. */
export function clearWorkflowRuns(): WorkflowRunsClearResult {
  return { cleared: devRecorder().clear() }
}
