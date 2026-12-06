import type { WorkflowDriver, WorkflowRunStatus } from "./types.ts"

/** One Workflow run as the operations return it. The start payload is not included. */
export interface WorkflowRunView {
  completedAt?: string
  createdAt?: string
  error?: { code?: string, message: string, name?: string }
  id: string
  metadata?: unknown
  provider: WorkflowDriver
  result?: unknown
  startedAt?: string
  status: WorkflowRunStatus
  workflow: string
}

export interface WorkflowRunResult {
  /** `workflow.get` adds the steps of a run that `vite dev` recorded. */
  run: WorkflowRunView | WorkflowRunDetailView
}

/** One step of a run that `vite dev` recorded. */
export interface WorkflowRunStepView {
  completedAt?: string
  error?: { code?: string, message: string, name?: string }
  name: string
  output?: unknown
  startedAt: string
  status: "completed" | "failed" | "running"
}

/** A run that `vite dev` recorded, with its steps. */
export interface WorkflowRunDetailView extends WorkflowRunView {
  steps: WorkflowRunStepView[]
}

/** The statuses that `workflow.runs-list` filters by. */
export type WorkflowRunsListStatus = Extract<WorkflowRunStatus, "completed" | "failed" | "queued" | "running">

/** Result of `workflow.runs-list`. The runs are newest first and have no steps. */
export interface WorkflowRunsListResult {
  runs: Array<WorkflowRunView & { stepCount: number }>
}

/** The statuses that `workflow.list` filters by: each status of a run except `unknown`. */
export type WorkflowListStatus = Exclude<WorkflowRunStatus, "unknown">

/** Result of `workflow.list`: one page of the runs of one Workflow, newest first, without results. */
export interface WorkflowListResult {
  /** Pass it as `cursor` for older runs. It is not set on the last page. */
  cursor?: string
  runs: WorkflowRunView[]
}

/** Result of `workflow.runs-clear`: the number of recorded runs that it removed. */
export interface WorkflowRunsClearResult {
  cleared: number
}

/** The operations of `vitehub workflow`. Each maps to one method of `useWorkflow(name)`. */
export type WorkflowOperationName = "cancel" | "get" | "list" | "pause" | "restart" | "resume" | "send-event" | "start" | "start-batch"

/** Result of `workflow.start-batch`: the runs that started, and the items that failed with their index. */
export interface WorkflowBatchRunResult {
  errors: Array<{ code: string, index: number, message: string }>
  runs: WorkflowRunView[]
}

/** Result of `workflow.send-event`: the run that got the event. */
export interface WorkflowSendEventResult {
  id: string
}
