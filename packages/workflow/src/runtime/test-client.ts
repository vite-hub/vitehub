import type { ViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import type { WorkflowDriver, WorkflowRun, WorkflowRunList } from "../types.ts"
import type { WorkflowDriverListOptions } from "./driver.ts"

/** One Workflow run that the app started while test mode was on. */
export interface WorkflowTestRun {
  deferred: boolean
  id: string
  payload: unknown
  status: "queued" | "cancelled"
  workflow: string
}

/** The started runs of the current test. `vite-hub/test` reads the same list. */
export function workflowTestRuns(test: ViteHubTestMode): WorkflowTestRun[] {
  return test.backend("workflow", () => [] as WorkflowTestRun[])
}

function toWorkflowRun<TPayload>(run: WorkflowTestRun, provider: WorkflowDriver): WorkflowRun<TPayload, unknown> {
  // SAFETY: The run stores the payload that the caller passed with this payload type.
  return { driver: provider, id: run.id, payload: run.payload as TPayload, status: run.status }
}

/** Records the run and does not start its handler, so a test asserts what the app started. */
export function recordWorkflowTestRun<TPayload>(test: ViteHubTestMode, provider: WorkflowDriver, input: { deferred: boolean, id: string, name: string, payload: TPayload | undefined }): WorkflowRun<TPayload, unknown> {
  const runs = workflowTestRuns(test)
  const existing = runs.find(run => run.workflow === input.name && run.id === input.id)
  if (existing) return toWorkflowRun(existing, provider)
  const run: WorkflowTestRun = { deferred: input.deferred, id: input.id, payload: structuredClone(input.payload), status: "queued", workflow: input.name }
  runs.push(run)
  return toWorkflowRun(run, provider)
}

/** Returns a recorded run, or a run with status `unknown` when the test started no run with this id. */
export function getWorkflowTestRun(test: ViteHubTestMode, provider: WorkflowDriver, name: string, id: string, cancel = false): WorkflowRun<unknown, unknown> {
  const run = workflowTestRuns(test).find(item => item.workflow === name && item.id === id)
  if (!run) return { driver: provider, id, status: "unknown" }
  if (cancel) run.status = "cancelled"
  return toWorkflowRun(run, provider)
}

/** The recorded runs of one Workflow, newest first. The cursor is the number of runs that earlier pages returned. */
export function listWorkflowTestRuns(test: ViteHubTestMode, provider: WorkflowDriver, name: string, options: WorkflowDriverListOptions): WorkflowRunList {
  const runs = workflowTestRuns(test).filter(run => run.workflow === name && (options.status === undefined || run.status === options.status)).reverse()
  const offset = options.cursor === undefined ? 0 : Number(options.cursor)
  const page = Number.isInteger(offset) && offset >= 0 ? runs.slice(offset, offset + options.limit) : []
  const next = offset + page.length
  return {
    ...(next < runs.length && page.length ? { cursor: String(next) } : {}),
    runs: page.map(run => ({ driver: provider, id: run.id, name, status: run.status })),
  }
}
