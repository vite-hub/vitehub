import { resolveWaitUntil } from "@vite-hub/internal/runtime/cloudflare-env"
import { inlineWorkflowCapabilities } from "../capabilities.ts"
import { tryDeserializeResponse } from "@vite-hub/runtime/internal/response"

import { workflowErrorDiagnostics } from "../error-diagnostics.ts"

import { getWorkflowDevRecorder } from "./dev-recorder.ts"
import { resolveDispatchObserver } from "./driver.ts"
import { runSerializedWorkflowHandler, runWithWorkflowRetries, waitInMemory } from "./execute.ts"
import { emitWorkflowFailed } from "./run-failed.ts"
import { toWorkflowRunError } from "./run-error.ts"

import type { WorkflowDefinition, WorkflowDriver, WorkflowEvent, WorkflowProviderStep, WorkflowRun, WorkflowRunList, WorkflowRunStatus, WorkflowRunSummary } from "../types.ts"
import type { WorkflowDriverListOptions, WorkflowDriverStartRequest, WorkflowDriverTarget, WorkflowRuntimeDriver } from "./driver.ts"

const finishedRunLimit = 1024
const finishedRunTtl = 5 * 60 * 1000
const finished: ReadonlySet<WorkflowRunStatus> = new Set(["cancelled", "completed", "failed"])

interface EventWaiter {
  deliver: (event: WorkflowEvent) => void
  type: string
}

interface InlineRun {
  completedAt?: Date
  controller: AbortController
  createdAt: Date
  definition: WorkflowDefinition
  error?: unknown
  events: WorkflowEvent[]
  expiresAt?: number
  generation: number
  id: string
  memo: Map<string, unknown>
  name: string
  order: number
  paused: boolean
  payload: unknown
  result?: unknown
  resumeWaiters: Array<() => void>
  runtimeEvent: unknown
  startAt?: number
  startedAt?: Date
  status: WorkflowRunStatus
  waiters: EventWaiter[]
}

const runs = new Map<string, InlineRun>()
let nextOrder = 0
let endedCount = 0

function runKey(name: string, id: string): string {
  return `${name.length}:${name}:${id}`
}

function pruneRuns(): void {
  const now = Date.now()
  let ended = 0
  for (const [key, run] of runs) {
    if (run.expiresAt === undefined) continue
    if (run.expiresAt <= now) runs.delete(key)
    else ended++
  }
  for (const [key, run] of runs) {
    if (ended <= finishedRunLimit) break
    if (run.expiresAt === undefined) continue
    runs.delete(key)
    ended--
  }
  endedCount = ended
}

function markEnded(run: InlineRun): void {
  const wasEnded = run.expiresAt !== undefined
  run.completedAt = new Date()
  run.expiresAt = Date.now() + finishedRunTtl
  run.waiters = []
  if (!wasEnded) {
    endedCount++
    if (endedCount > finishedRunLimit) pruneRuns()
  }
}

/** @internal Forgets every inline run and stops the ones that run. Tests call it between cases. */
export function resetInlineWorkflowRuns(): void {
  for (const run of runs.values()) {
    run.generation++
    run.controller.abort(new Error("The Workflow runtime was reset."))
  }
  runs.clear()
  endedCount = 0
}

function findRun(name: string, id: string): InlineRun | undefined {
  const key = runKey(name, id)
  const run = runs.get(key)
  if (!run) return undefined
  if (run.expiresAt !== undefined && run.expiresAt <= Date.now()) {
    runs.delete(key)
    endedCount--
    return undefined
  }
  return run
}

function listRuns(driver: WorkflowDriver, name: string, { cursor, limit, status }: WorkflowDriverListOptions): WorkflowRunList {
  pruneRuns()
  const before = cursor === undefined ? Number.POSITIVE_INFINITY : Number(cursor)
  if (Number.isNaN(before)) throw workflowErrorDiagnostics.WORKFLOW_LIST_OPTIONS_INVALID({ option: "cursor", value: JSON.stringify(cursor) })
  const matches = [...runs.values()]
    .filter(run => run.name === name && run.order < before)
    .filter(run => status === undefined || runStatus(run) === status)
    .sort((left, right) => right.order - left.order)
  const page = matches.slice(0, limit)
  return {
    cursor: matches.length > limit ? String(page.at(-1)!.order) : null,
    items: page.map(run => toSummary(run, driver)),
  }
}

function toResult(value: unknown): unknown {
  return tryDeserializeResponse(value) ?? value
}

function runStatus(run: InlineRun): WorkflowRunStatus {
  return run.paused && !finished.has(run.status) ? "paused" : run.status
}

function toSummary(run: InlineRun, driver: WorkflowDriver): WorkflowRunSummary {
  return {
    ...(run.completedAt ? { completedAt: run.completedAt } : {}),
    createdAt: run.createdAt,
    driver,
    id: run.id,
    name: run.name,
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    status: runStatus(run),
  }
}

function toRun(run: InlineRun, driver: WorkflowDriver): WorkflowRun {
  return {
    ...toSummary(run, driver),
    ...(run.status === "failed" ? { error: toWorkflowRunError(run.error) } : {}),
    metadata: { mode: "inline" },
    payload: run.payload,
    ...(run.status === "completed" ? { result: toResult(run.result) } : {}),
  }
}

function recordedRun(name: string, id: string, driver: WorkflowDriver): WorkflowRun | undefined {
  const record = getWorkflowDevRecorder()?.get(name, id)
  if (record?.status !== "completed" && record?.status !== "failed") return undefined
  return {
    ...(record.status === "failed" ? { error: toWorkflowRunError(record.error) } : {}),
    driver,
    id,
    metadata: { mode: "inline" },
    name,
    ...(record.status === "completed" ? { result: toResult(record.result) } : {}),
    status: record.status,
  }
}

function cancelReason(): Error {
  const error = new Error("The Workflow run was cancelled.")
  error.name = "AbortError"
  return error
}

function takeBufferedEvent(run: InlineRun, type: string): WorkflowEvent | undefined {
  const index = run.events.findIndex(event => event.type === type)
  return index === -1 ? undefined : run.events.splice(index, 1)[0]
}

async function waitForEvent(run: InlineRun, type: string, timeout: number | undefined, signal: AbortSignal): Promise<WorkflowEvent | null> {
  const buffered = takeBufferedEvent(run, type)
  if (buffered) return buffered
  signal.throwIfAborted()
  return await new Promise<WorkflowEvent | null>((resolve, reject) => {
    const timer = new AbortController()
    const done = () => {
      timer.abort()
      signal.removeEventListener("abort", abort)
      const index = run.waiters.indexOf(waiter)
      if (index !== -1) run.waiters.splice(index, 1)
    }
    const abort = () => {
      done()
      reject(signal.reason)
    }
    const waiter: EventWaiter = {
      deliver: (event) => {
        done()
        resolve(event)
      },
      type,
    }
    run.waiters.push(waiter)
    signal.addEventListener("abort", abort, { once: true })
    if (timeout !== undefined) {
      void waitInMemory(timeout, timer.signal).then(() => {
        done()
        resolve(null)
      }, () => {})
    }
  })
}

function createInlineStep(run: InlineRun, generation: number, signal: AbortSignal): WorkflowProviderStep {
  const live = () => run.generation === generation && !finished.has(run.status)
  const setStatus = (status: WorkflowRunStatus) => {
    if (live()) run.status = status
  }
  const stopOrWaitAtStepBoundary = async () => {
    signal.throwIfAborted()
    while (run.paused) {
      await new Promise<void>(resolve => run.resumeWaiters.push(resolve))
      signal.throwIfAborted()
    }
    setStatus("running")
  }
  const once = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    await stopOrWaitAtStepBoundary()
    // SAFETY: Each name stores the result of the one call that wrote it.
    if (run.memo.has(name)) return run.memo.get(name) as T
    const value = await work()
    signal.throwIfAborted()
    run.memo.set(name, value)
    return value
  }
  const waiting = async <T>(work: () => Promise<T>): Promise<T> => {
    setStatus("waiting")
    try {
      return await work()
    }
    finally {
      setStatus("running")
    }
  }
  return {
    do: async (name, options, attempt) => await once(name, async () => {
      const retry = () => runWithWorkflowRetries(options, attempt, async milliseconds => await waitInMemory(milliseconds, signal))
      const recorder = getWorkflowDevRecorder()
      return recorder ? await recorder.step(name, retry) : await retry()
    }),
    sleep: async (name, milliseconds) => {
      await once(name, async () => await waiting(async () => {
        await waitInMemory(milliseconds, signal)
        return null
      }))
    },
    waitForEvent: async (name, { timeout, type = name }) => await once(name, async () => await waiting(() => waitForEvent(run, type, timeout, signal))),
  }
}

function execute(run: InlineRun, driver: WorkflowDriver): void {
  const generation = ++run.generation
  const controller = new AbortController()
  run.controller = controller
  const signal = controller.signal
  const live = () => run.generation === generation
  const recordRun = getWorkflowDevRecorder()?.start(run.name, run.id, driver)
  const work = () => runSerializedWorkflowHandler({
    id: run.id,
    name: run.name,
    payload: run.payload,
    driver,
    signal,
    step: createInlineStep(run, generation, signal),
    timestamp: run.createdAt,
  }, run.definition)
  const body = async () => {
    if (run.startAt !== undefined) await waitInMemory(Math.max(0, run.startAt - Date.now()), signal)
    if (!live()) return
    run.startAt = undefined
    run.startedAt = new Date()
    run.status = "running"
    const result = recordRun ? await recordRun(work) : await work()
    if (!live()) return
    run.result = result
    run.status = "completed"
  }
  const promise = body().catch(async (error: unknown) => {
    if (!live()) return
    run.error = error
    run.status = "failed"
    await emitWorkflowFailed(run.name, run.id, error, run.definition)
  }).finally(() => {
    if (!live()) return
    markEnded(run)
  })
  resolveWaitUntil(run.runtimeEvent)?.(promise)
}

const warnedDelays = new Set<string>()

function warnDelayedRun(name: string, startAt: number | undefined): void {
  const mode = globalThis.process?.env?.NODE_ENV
  if (startAt === undefined || getWorkflowDevRecorder() || mode === "development" || mode === "test" || warnedDelays.has(name)) return
  warnedDelays.add(name)
  console.warn(`[vitehub:workflow] The Workflow ${JSON.stringify(name)} starts later in an inline run. A timer in this process holds the run, so a restart loses it. Use a durable driver for a durable delay.`)
}

function requireRun(target: WorkflowDriverTarget): InlineRun {
  const run = findRun(target.name, target.id)
  if (!run) throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: target.id })
  return run
}

function wake(run: InlineRun): void {
  const waiters = run.resumeWaiters.splice(0)
  for (const resolve of waiters) resolve()
}

/**
 * The inline driver: runs execute in this process and keep their state in memory. It emulates every operation, so
 * `vite dev` and tests behave like a durable host. Nothing survives a restart of the process.
 */
export function createInlineWorkflowDriver(driverName: WorkflowDriver): WorkflowRuntimeDriver {
  const driver: WorkflowRuntimeDriver = {
    capabilities: inlineWorkflowCapabilities,
    driver: driverName,
    async start<TPayload>(request: WorkflowDriverStartRequest<TPayload>) {
      const existing = findRun(request.name, request.id)
      // SAFETY: The run with this key belongs to this Workflow, so it has its payload type.
      if (existing) return toRun(existing, driverName) as WorkflowRun<TPayload>
      const recorded = recordedRun(request.name, request.id, driverName)
      // SAFETY: As above, the recorded run belongs to this Workflow.
      if (recorded) return recorded as WorkflowRun<TPayload>
      warnDelayedRun(request.name, request.startAt)
      const run: InlineRun = {
        controller: new AbortController(),
        createdAt: new Date(),
        // SAFETY: The run passes `payload` to this definition, so the erased payload type matches.
        definition: request.definition as WorkflowDefinition,
        events: [],
        generation: 0,
        id: request.id,
        memo: new Map(),
        name: request.name,
        order: nextOrder++,
        paused: false,
        payload: request.payload,
        resumeWaiters: [],
        runtimeEvent: request.runtimeEvent,
        ...(request.startAt === undefined ? {} : { startAt: request.startAt }),
        status: "queued",
        waiters: [],
      }
      runs.set(runKey(run.name, run.id), run)
      resolveDispatchObserver(request.runtimeEvent)?.()
      execute(run, driverName)
      // SAFETY: As above, the run has the payload type of this request.
      return toRun(run, driverName) as WorkflowRun<TPayload>
    },
    startBatch: async requests => await Promise.all(requests.map(request => driver.start(request))),
    async get({ id, name }) {
      const run = findRun(name, id)
      if (run) return toRun(run, driverName)
      return recordedRun(name, id, driverName) ?? { driver: driverName, id, name, status: "unknown" }
    },
    async sendEvent(target, event) {
      const run = findRun(target.name, target.id)
      if (!run) {
        if (recordedRun(target.name, target.id, driverName)) throw workflowErrorDiagnostics.WORKFLOW_EVENT_NOT_WAITING({ run: target.id })
        throw workflowErrorDiagnostics.WORKFLOW_RUN_NOT_FOUND({ run: target.id })
      }
      if (finished.has(run.status)) throw workflowErrorDiagnostics.WORKFLOW_EVENT_NOT_WAITING({ run: target.id })
      const waiter = run.waiters.find(({ type }) => type === event.type)
      if (waiter) waiter.deliver(event)
      else run.events.push(event)
    },
    async cancel(target) {
      const run = findRun(target.name, target.id)
      if (!run) return await driver.get(target)
      if (finished.has(run.status)) return toRun(run, driverName)
      run.generation++
      run.controller.abort(cancelReason())
      run.paused = false
      wake(run)
      run.status = "cancelled"
      markEnded(run)
      return toRun(run, driverName)
    },
    async pause(target) {
      const run = requireRun(target)
      if (!finished.has(run.status)) run.paused = true
      return toRun(run, driverName)
    },
    async resume(target) {
      const run = requireRun(target)
      run.paused = false
      wake(run)
      return toRun(run, driverName)
    },
    async restart(target) {
      const run = requireRun(target)
      run.generation++
      run.controller.abort(cancelReason())
      run.paused = false
      wake(run)
      run.memo = new Map()
      run.events = []
      run.waiters = []
      run.createdAt = new Date()
      run.order = nextOrder++
      if (run.expiresAt !== undefined) endedCount--
      for (const key of ["completedAt", "error", "expiresAt", "result", "startAt", "startedAt"] as const) delete run[key]
      run.status = "queued"
      execute(run, driverName)
      return toRun(run, driverName)
    },
    list: async ({ name }, options) => listRuns(driverName, name, options),
  }
  return driver
}
