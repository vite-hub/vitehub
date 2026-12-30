/**
 * The Vercel driver. The build compiles each discovered Workflow into a Workflow DevKit entry
 * (`internal/vercel-step-transform.ts`) and puts the DevKit ID of each entry in the registry. This driver starts and
 * reads the runs through DevKit's `workflow/api`: `start()`, `getRun()`, `getHookByToken()` and `resumeHook()`.
 *
 * Run IDs: a run that the caller does not name has its DevKit ID (`wrun_...`). `start({ id })` gives the run a DevKit
 * start Hook with the token `vercelRunIdToken(name, id)`. DevKit admits one run per token, so a second start with the
 * same ID gets the first run (DevKit throws `HookConflictError` with it). The other operations find the DevKit run of a
 * custom ID through that Hook. The Hook keeps its token for 30 days from the start, the most that DevKit allows, or
 * until the run ends when it runs longer. After that, the ID is free again. The run of a DevKit ID gets its events through
 * `vercelEventToken(runId)`, so `sendEvent()` with a custom ID reads the run first. A run with a custom ID also has the
 * DevKit attribute `vitehub.id`, so `list()` reports the custom ID.
 *
 * Event delivery: `sendEvent()` waits up to `eventHookWaitMs` (10s) for the run's event hook because DevKit creates the
 * hook at the run's first suspension (step, sleep, or wait), which can occur after `start()` returns.
 */
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isRecord } from "@vite-hub/internal/object"

import { vercelCapabilities } from "../capabilities.ts"
import { createWorkflowError } from "../errors.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { vercelEventToken } from "../integrations/vercel.ts"
import { toWorkflowRunSummary, unsupportedDriverOperation } from "./driver.ts"
import { isWorkflowBoundaryError, runWorkflowProviderOperation } from "./provider-operation.ts"
import { toWorkflowRunError } from "./run-error.ts"

import type { WorkflowEvent, WorkflowRun, WorkflowRunError, WorkflowRunList, WorkflowRunStatus, WorkflowRunStep } from "../types.ts"
import type { WorkflowDriverListOptions, WorkflowDriverStartRequest, WorkflowDriverTarget, WorkflowRuntimeDriver } from "./driver.ts"
import type { VercelRunInput } from "./vercel-step.ts"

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

export interface VercelEvent {
  correlationId?: string
  eventType: string
}

type VercelRunStatus = "cancelled" | "completed" | "failed" | "pending" | "running"

/** The options of DevKit `start()` that the driver uses. */
export interface VercelStartOptions {
  attributes?: Record<string, string>
  experimental_hook?: { experimental_minRetention?: number, token: string }
}

export interface VercelWorkflowRuntime {
  getHookByToken: (token: string) => Promise<{ runId: string }>
  getRun: (id: string) => VercelRun
  listEvents: (id: string) => Promise<VercelEvent[]>
  /** One page of the runs of the DevKit entry `workflowName`, newest first, without their input and output. */
  listRuns: (options: { cursor?: string, limit: number, status?: VercelRunStatus, workflowName: string }) => Promise<{ cursor?: string, data: unknown[], hasMore: boolean }>
  listSteps: (id: string) => Promise<VercelStep[]>
  resumeHook: (token: string, payload: unknown) => Promise<unknown>
  start: (workflow: { workflowId: string }, args: unknown[], options?: VercelStartOptions) => Promise<VercelRun>
}

interface VercelWorldPages {
  list: (options: { pagination: { cursor?: string, limit: number, sortOrder: "asc" }, resolveData: "none", runId: string }) => Promise<{ cursor?: string | null, data: unknown[], hasMore: boolean }>
}

interface VercelWorld {
  events: VercelWorldPages
  runs: {
    list: (options: { pagination: { cursor?: string, limit: number, sortOrder: "desc" }, resolveData: "none", status?: VercelRunStatus, workflowName: string }) => Promise<{ cursor?: string | null, data: unknown[], hasMore: boolean }>
  }
  steps: VercelWorldPages
}

interface VercelWorkflowApiModule {
  getHookByToken: VercelWorkflowRuntime["getHookByToken"]
  getRun: (id: string) => VercelRun
  resumeHook: VercelWorkflowRuntime["resumeHook"]
  start: VercelWorkflowRuntime["start"]
}

interface VercelWorkflowRuntimeModule {
  getWorld: () => Promise<VercelWorld> | VercelWorld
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

const vercelPageLimit = 100

async function listAll(pages: VercelWorldPages, runId: string, label: string): Promise<unknown[]> {
  const items: unknown[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = normalizePage(await pages.list({
      pagination: { cursor, limit: vercelPageLimit, sortOrder: "asc" },
      resolveData: "none",
      runId,
    }), label)
    items.push(...page.data)
    if (!page.hasMore) break
    if (typeof page.cursor !== "string" || !page.cursor || cursors.has(page.cursor)) throw invalidVercelResult(`${label} pagination cursor`)
    cursors.add(page.cursor)
    cursor = page.cursor
  } while (cursor)
  return items
}

function createVercelWorkflowRuntime(api: VercelWorkflowApiModule, runtime: VercelWorkflowRuntimeModule): VercelWorkflowRuntime {
  return {
    getHookByToken: api.getHookByToken,
    getRun: api.getRun,
    async listEvents(id) {
      return (await listAll((await runtime.getWorld()).events, id, "event")).map((event) => {
        if (!isRecord(event) || typeof event.eventType !== "string") throw invalidVercelResult("event")
        return { eventType: event.eventType, ...(typeof event.correlationId === "string" ? { correlationId: event.correlationId } : {}) }
      })
    },
    async listRuns({ cursor, limit, status, workflowName }) {
      return normalizePage(await (await runtime.getWorld()).runs.list({
        pagination: { ...(cursor === undefined ? {} : { cursor }), limit, sortOrder: "desc" },
        resolveData: "none",
        ...(status === undefined ? {} : { status }),
        workflowName,
      }), "run")
    },
    async listSteps(id) {
      // SAFETY: normalizeSteps validates every provider step before public use.
      return await listAll((await runtime.getWorld()).steps, id, "step") as VercelStep[]
    },
    resumeHook: api.resumeHook,
    start: api.start,
  }
}

let runtimeLoader: () => Promise<VercelWorkflowRuntime> = loadVercelWorkflowRuntime

export function setVercelWorkflowRuntimeLoader(loader?: () => Promise<VercelWorkflowRuntime>): void {
  runtimeLoader = loader || loadVercelWorkflowRuntime
}

/** The Vercel server entry passes the DevKit modules of its bundle, so the driver does not import them by name. */
export function setVercelWorkflowRuntimeModules(api: VercelWorkflowApiModule, runtime: VercelWorkflowRuntimeModule): void {
  runtimeLoader = async () => createVercelWorkflowRuntime(api, runtime)
}

async function getVercelWorkflowRuntime(): Promise<VercelWorkflowRuntime> {
  try {
    return await runtimeLoader()
  }
  catch (error) {
    if (isWorkflowBoundaryError(error)) throw error
    throw createWorkflowError({ cause: error, code: "VERCEL_WORKFLOW_SDK_LOAD_FAILED", details: { driver: "vercel" } })
  }
}

const statusMap: Record<string, WorkflowRunStatus> = {
  cancelled: "cancelled",
  completed: "completed",
  failed: "failed",
  pending: "queued",
  running: "running",
}

const finishedStatuses: ReadonlySet<WorkflowRunStatus> = new Set(["cancelled", "completed", "failed"])

const devKitRunIdPrefix = "wrun_"

const customIdAttribute = "vitehub.id"

const customIdRetentionMs = 30 * 24 * 60 * 60 * 1000

/** The token of the DevKit start Hook that maps the custom run ID `id` of the Workflow `name` to its DevKit run. */
export function vercelRunIdToken(name: string, id: string): string {
  return `vitehub:run:${name}:${id}`
}

function isNamedError(error: unknown, name: string): boolean {
  return isRecord(error) && error.name === name
}

function invalidVercelResult(field: string): Error {
  return workflowErrorDiagnostics.WORKFLOW_R0026({ message: `Vercel Workflow provider returned an invalid ${field}.` })
}

function normalizePage(page: unknown, label: string): { cursor?: string, data: unknown[], hasMore: boolean } {
  if (!isRecord(page)) throw invalidVercelResult(`${label} page`)
  const { cursor, data, hasMore } = page
  if (!Array.isArray(data)) throw invalidVercelResult(`${label} page data`)
  if (typeof hasMore !== "boolean") throw invalidVercelResult(`${label} page hasMore flag`)
  if (cursor !== undefined && cursor !== null && typeof cursor !== "string") throw invalidVercelResult(`${label} page cursor`)
  return { ...(typeof cursor === "string" ? { cursor } : {}), data, hasMore }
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
    // SAFETY: Date.prototype.getTime throws for a value that is not a Date, and the catch reports it.
    timestamp = Date.prototype.getTime.call(value as Date)
  }
  catch {
    throw invalidVercelResult(field)
  }
  if (!Number.isFinite(timestamp)) throw invalidVercelResult(field)
  return new Date(timestamp)
}

function normalizeStepError(error: unknown): { code?: string, message: string } | undefined {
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
  if (isRecord(error)) {
    if (typeof error.message === "string") return { ...(typeof error.code === "string" ? { code: error.code } : {}), message: error.message }
    if (error.error !== undefined) return normalizeStepError(error.error)
  }
  return { message: "Workflow step failed." }
}

function normalizeSteps(steps: unknown): WorkflowRunStep[] {
  if (!Array.isArray(steps)) throw invalidVercelResult("step list")
  return steps.map((step) => {
    if (!isRecord(step)) throw invalidVercelResult("step")
    if (typeof step.attempt !== "number" || !Number.isFinite(step.attempt)) throw invalidVercelResult("step attempt")
    if (typeof step.stepId !== "string" || !step.stepId) throw invalidVercelResult("step ID")
    if (typeof step.stepName !== "string" || !step.stepName) throw invalidVercelResult("step name")
    return {
      attempt: step.attempt,
      completedAt: normalizeDate(step.completedAt, "step completion date"),
      error: normalizeStepError(step.error),
      id: step.stepId,
      name: step.stepName,
      startedAt: normalizeDate(step.startedAt, "step start date"),
      status: normalizeStatus(step.status),
    }
  })
}

function hasOpenWait(events: VercelEvent[]): boolean {
  const completed = new Set(events.filter(event => event.eventType === "wait_completed").map(event => event.correlationId))
  return events.some(event => event.eventType === "wait_created" && !completed.has(event.correlationId))
}

async function readRunError(run: VercelRun): Promise<WorkflowRunError> {
  try {
    await run.returnValue
  }
  catch (error) {
    const cause = isRecord(error) && error.name === "WorkflowRunFailedError" ? error.cause : undefined
    return toWorkflowRunError(cause ?? error)
  }
  return toWorkflowRunError(undefined)
}

async function readRun(runtime: VercelWorkflowRuntime, workflowId: string, id: string): Promise<VercelRun | null | undefined> {
  return await runWorkflowProviderOperation("vercel", "get-run", async () => {
    const run = runtime.getRun(id)
    const exists = await run.exists
    if (typeof exists !== "boolean") throw invalidVercelResult("existence state")
    if (!exists) return undefined
    const workflowName = await run.workflowName
    if (typeof workflowName !== "string") throw invalidVercelResult("workflow name")
    return workflowName === workflowId ? run : null
  })
}

async function findCustomRunId(runtime: VercelWorkflowRuntime, target: WorkflowDriverTarget): Promise<string | undefined> {
  return await runWorkflowProviderOperation("vercel", "get-run", async () => {
    try {
      const hook = await runtime.getHookByToken(vercelRunIdToken(target.name, target.id))
      return normalizeRunId(isRecord(hook) ? hook.runId : undefined)
    }
    catch (error) {
      if (isNamedError(error, "HookNotFoundError")) return undefined
      throw error
    }
  })
}

async function findRun(runtime: VercelWorkflowRuntime, workflowId: string, target: WorkflowDriverTarget): Promise<VercelRun | undefined> {
  if (target.id.startsWith(devKitRunIdPrefix)) {
    const run = await readRun(runtime, workflowId, target.id)
    if (run !== undefined) return run ?? undefined
  }
  const runId = await findCustomRunId(runtime, target)
  return runId === undefined ? undefined : await readRun(runtime, workflowId, runId) ?? undefined
}

async function readStatus(runtime: VercelWorkflowRuntime, run: VercelRun): Promise<WorkflowRunStatus> {
  const status = await runWorkflowProviderOperation("vercel", "get-run", async () => normalizeStatus(await run.status))
  if (status !== "running") return status
  const events = await runWorkflowProviderOperation("vercel", "get-run", () => runtime.listEvents(run.runId))
  return hasOpenWait(events) ? "waiting" : "running"
}

function unknownRun(target: WorkflowDriverTarget): WorkflowRun {
  return { driver: "vercel", id: target.id, name: target.name, status: "unknown" }
}

async function inspectRun(runtime: VercelWorkflowRuntime, workflowId: string, target: WorkflowDriverTarget): Promise<WorkflowRun> {
  const run = await findRun(runtime, workflowId, target)
  return run ? await describeRun(runtime, run, target) : unknownRun(target)
}

async function describeRun(runtime: VercelWorkflowRuntime, run: VercelRun, target: WorkflowDriverTarget): Promise<WorkflowRun> {
  const [status, dates, steps] = await Promise.all([
    readStatus(runtime, run),
    runWorkflowProviderOperation("vercel", "get-run", async () => {
      const [createdAt, startedAt, completedAt] = await Promise.all([run.createdAt, run.startedAt, run.completedAt])
      return {
        completedAt: normalizeDate(completedAt, "completion date"),
        createdAt: normalizeDate(createdAt, "creation date"),
        startedAt: normalizeDate(startedAt, "start date"),
      }
    }),
    runWorkflowProviderOperation("vercel", "list-steps", async () => normalizeSteps(await runtime.listSteps(run.runId))),
  ])
  const output = status === "completed" ? await runWorkflowProviderOperation("vercel", "get-run", async () => {
    try {
      return { result: await run.returnValue }
    }
    catch (error) {
      if (isNamedError(error, "RunExpiredError")) return {}
      throw error
    }
  }) : {}
  const error = status === "failed" ? await readRunError(run) : undefined
  return {
    ...dates,
    ...(error ? { error } : {}),
    driver: "vercel",
    id: target.id,
    metadata: { workflow: target.name },
    name: target.name,
    ...output,
    status,
    steps,
  }
}

const eventHookWaitMs = 10_000
const eventHookPollMs = 100

async function sendEvent(runtime: VercelWorkflowRuntime, workflowId: string, target: WorkflowDriverTarget, event: WorkflowEvent): Promise<void> {
  const deadline = Date.now() + eventHookWaitMs
  const run = await findRun(runtime, workflowId, target)
  if (!run) throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: target.id })
  for (;;) {
    const resumed = await runWorkflowProviderOperation("vercel", "send-event", async () => {
      try {
        await runtime.resumeHook(vercelEventToken(run.runId), event)
        return true
      }
      catch (error) {
        if (isNamedError(error, "HookNotFoundError")) return false
        throw error
      }
    })
    if (resumed) return
    const status = await runWorkflowProviderOperation("vercel", "get-run", async () => normalizeStatus(await run.status))
    if (finishedStatuses.has(status) || Date.now() >= deadline) throw workflowErrorDiagnostics.WORKFLOW_EVENT_NOT_WAITING({ run: target.id })
    await new Promise(resolve => setTimeout(resolve, eventHookPollMs))
  }
}

async function startCustomIdRun(runtime: VercelWorkflowRuntime, workflowId: string, request: WorkflowDriverStartRequest, input: VercelRunInput): Promise<WorkflowRun | undefined> {
  const existingRunId = await runWorkflowProviderOperation("vercel", "start", async () => {
    try {
      await runtime.start({ workflowId }, [input], { attributes: { [customIdAttribute]: request.id }, experimental_hook: { experimental_minRetention: customIdRetentionMs, token: vercelRunIdToken(request.name, request.id) } })
      return undefined
    }
    catch (error) {
      if (!isNamedError(error, "HookConflictError")) throw error
      return normalizeRunId(isRecord(error) ? error.conflictingRunId : undefined)
    }
  })
  if (existingRunId === undefined) return undefined
  const existing = await readRun(runtime, workflowId, existingRunId)
  return existing ? await describeRun(runtime, existing, request) : unknownRun(request)
}

const devKitListStatuses: Readonly<Record<NonNullable<WorkflowDriverListOptions["status"]>, VercelRunStatus | undefined>> = {
  cancelled: "cancelled",
  completed: "completed",
  failed: "failed",
  paused: undefined,
  queued: "pending",
  running: "running",
  waiting: "running",
}

const vercelBatchConcurrency = 10

async function listRuns(runtime: VercelWorkflowRuntime, workflowId: string, name: string, { cursor, limit, status }: WorkflowDriverListOptions): Promise<WorkflowRunList> {
  const devKitStatus = status === undefined ? undefined : devKitListStatuses[status]
  if (status !== undefined && devKitStatus === undefined) return { cursor: null, items: [] }
  const page = await runWorkflowProviderOperation("vercel", "list-runs", async () => await runtime.listRuns({
    ...(cursor === undefined ? {} : { cursor }),
    limit,
    ...(devKitStatus === undefined ? {} : { status: devKitStatus }),
    workflowName: workflowId,
  }))
  const runs = await mapWithLimit(page.data, vercelBatchConcurrency, async (record): Promise<WorkflowRun> => {
    if (!isRecord(record)) throw invalidVercelResult("run")
    const runId = normalizeRunId(record.runId)
    const attributes = isRecord(record.attributes) ? record.attributes : {}
    const customId = attributes[customIdAttribute]
    let runStatus = normalizeStatus(record.status)
    if (runStatus === "running") {
      const events = await runWorkflowProviderOperation("vercel", "list-runs", () => runtime.listEvents(runId))
      if (hasOpenWait(events)) runStatus = "waiting"
    }
    return {
      completedAt: normalizeDate(record.completedAt ?? undefined, "completion date"),
      createdAt: normalizeDate(record.createdAt, "creation date"),
      driver: "vercel",
      id: typeof customId === "string" && customId ? customId : runId,
      name,
      startedAt: normalizeDate(record.startedAt ?? undefined, "start date"),
      status: runStatus,
    }
  })
  return {
    cursor: page.hasMore && page.cursor ? page.cursor : null,
    items: (status === undefined ? runs : runs.filter(run => run.status === status)).map(toWorkflowRunSummary),
  }
}

/**
 * The driver of a Workflow that the Vercel build compiled into the DevKit entry `workflowId`. A delayed run sleeps
 * until `startAt` before `run` starts. `startBatch()` runs distinct starts with bounded concurrency and serializes
 * duplicate custom IDs in input order.
 */
export function createVercelDriver(workflowId: string, onDispatch?: () => void): WorkflowRuntimeDriver {
  async function startOne<TPayload>(runtime: VercelWorkflowRuntime, request: WorkflowDriverStartRequest<TPayload>): Promise<WorkflowRun<TPayload>> {
    const { customId, name, payload, startAt } = request
    const input: VercelRunInput = { ...(customId ? { id: request.id } : {}), payload, ...(startAt === undefined ? {} : { startAt }) }
    onDispatch?.()
    if (customId) {
      const existing = await startCustomIdRun(runtime, workflowId, request, input)
      // SAFETY: The run of this custom ID belongs to this Workflow, so it has its payload type.
      if (existing) return existing as WorkflowRun<TPayload>
      return { driver: "vercel", id: request.id, metadata: { workflow: name }, name, payload, status: "queued" }
    }
    const id = await runWorkflowProviderOperation("vercel", "start", async () => normalizeRunId((await runtime.start({ workflowId }, [input])).runId))
    return { driver: "vercel", id, metadata: { workflow: name }, name, payload, status: "queued" }
  }

  const driver: WorkflowRuntimeDriver = {
    driver: "vercel",
    capabilities: vercelCapabilities,
    async start<TPayload>(request: WorkflowDriverStartRequest<TPayload>): Promise<WorkflowRun<TPayload>> {
      return await startOne(await getVercelWorkflowRuntime(), request)
    },
    async startBatch<TPayload>(requests: Array<WorkflowDriverStartRequest<TPayload>>): Promise<Array<WorkflowRun<TPayload>>> {
      if (!requests.length) return []
      const runtime = await getVercelWorkflowRuntime()
      const results: Array<WorkflowRun<TPayload>> = Array.from({ length: requests.length })
      const lanes: Array<Array<{ index: number, request: WorkflowDriverStartRequest<TPayload> }>> = []
      const customIdLanes = new Map<string, Array<{ index: number, request: WorkflowDriverStartRequest<TPayload> }>>()
      for (let index = 0; index < requests.length; index++) {
        const request = requests[index]!
        if (!request.customId) {
          lanes.push([{ index, request }])
          continue
        }
        let lane = customIdLanes.get(request.id)
        if (!lane) {
          lane = []
          customIdLanes.set(request.id, lane)
          lanes.push(lane)
        }
        lane.push({ index, request })
      }
      await mapWithLimit(lanes, vercelBatchConcurrency, async (lane) => {
        for (const { index, request } of lane) {
          results[index] = await startOne(runtime, request)
        }
      })
      return results
    },
    get: async target => await inspectRun(await getVercelWorkflowRuntime(), workflowId, target),
    list: async ({ name }, options) => await listRuns(await getVercelWorkflowRuntime(), workflowId, name, options),
    sendEvent: async (target, event) => await sendEvent(await getVercelWorkflowRuntime(), workflowId, target, event),
    async cancel(target) {
      const runtime = await getVercelWorkflowRuntime()
      const run = await findRun(runtime, workflowId, target)
      if (!run) return unknownRun(target)
      const current = await describeRun(runtime, run, target)
      if (current.status === "unknown" || finishedStatuses.has(current.status)) return current
      await runWorkflowProviderOperation("vercel", "cancel", async () => await run.cancel())
      return await describeRun(runtime, run, target)
    },
    pause: async () => unsupportedDriverOperation(vercelCapabilities, "pause"),
    resume: async () => unsupportedDriverOperation(vercelCapabilities, "resume"),
    restart: async () => unsupportedDriverOperation(vercelCapabilities, "restart"),
  }
  return driver
}
