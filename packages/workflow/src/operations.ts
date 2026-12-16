import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { WorkflowBatchRunResult, WorkflowListResult, WorkflowListStatus, WorkflowRunDetailView, WorkflowRunResult, WorkflowRunsClearResult, WorkflowRunView, WorkflowSendEventResult } from "./results.ts"

const runtime = () => import("./runtime/operations.ts")

const name = v.pipe(v.string(), v.check(value => value.trim() !== "", "Name a Workflow."))
const runId = v.pipe(v.string(), v.check(value => value.trim() !== "", "Pass the id of a run."))
const maxRequestBytes = 1024 * 1024

function defineWorkflowOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "workflows", user: false })
}

const delay = v.string()
const startItem = v.strictObject({ delay: v.optional(delay), id: v.optional(runId), payload: v.optional(v.unknown()) })

const start = defineWorkflowOperation<{ delay?: string, id?: string, payload?: unknown, workflow: string }, WorkflowRunResult>({
  cli: { positional: ["workflow", "payload"] },
  description: "Start a Workflow run by name. The payload is any JSON value. `id` sets the run id and `delay` starts the run later, such as \"10 minutes\". Hosts that cannot do that fail with WORKFLOW_OPERATION_UNSUPPORTED.",
  input: v.object({ delay: v.optional(delay), id: v.optional(runId), payload: v.optional(v.unknown()), workflow: name }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  maxRequestBytes,
  name: "workflow.start",
  run: async input => (await runtime()).runWorkflowOperation("start", input),
  report: () => "Started the Workflow run.",
})

const startBatch = defineWorkflowOperation<{ items: Array<{ delay?: string, id?: string, payload?: unknown }>, workflow: string }, WorkflowBatchRunResult>({
  cli: { format: formatBatch, positional: ["workflow", "items"] },
  description: "Start many runs of one Workflow. `items` is a JSON array of `{ payload, id?, delay? }`. An item that fails is listed with its index and the others start.",
  input: v.object({ items: v.pipe(v.array(startItem), v.minLength(1), v.maxLength(100)), workflow: name }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  maxRequestBytes,
  name: "workflow.start-batch",
  run: async input => (await runtime()).runWorkflowOperation("start-batch", input),
  report: () => "Started the Workflow runs.",
})

const get = defineWorkflowOperation<{ runId: string, workflow?: string }, WorkflowRunResult>({
  cli: { command: ["workflow", "runs", "get"], format: formatRun, positional: ["runId"] },
  description: "Show the status and result of a Workflow run, with its steps when `vite dev` recorded it. OpenWorkflow finds the Workflow of a stored run from its id. On other drivers, pass `workflow` for a run that this runtime did not start.",
  input: v.object({ runId, workflow: v.optional(name) }),
  kind: "read",
  mcp: { catalog: true },
  name: "workflow.get",
  run: async input => (await runtime()).runWorkflowOperation("get", input),
})

const list = defineWorkflowOperation<{ cursor?: string, limit?: number, status?: WorkflowListStatus, workflow: string }, WorkflowListResult>({
  cli: { format: formatList, positional: ["workflow"] },
  description: "List the runs of one Workflow, newest first, from its host, like `useWorkflow(name).list()`. Pass the returned `cursor` for older runs. Hosts that cannot list runs, such as Cloudflare, fail with WORKFLOW_OPERATION_UNSUPPORTED.",
  input: v.strictObject({
    cursor: v.optional(v.pipe(v.string(), v.minLength(1))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
    status: v.optional(v.picklist(["queued", "running", "waiting", "paused", "completed", "failed", "cancelled"])),
    workflow: name,
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "workflow.list",
  run: async input => (await runtime()).runWorkflowOperation("list", input),
})

const cancel = defineWorkflowOperation<{ runId: string, workflow?: string }, WorkflowRunResult>({
  cli: { positional: ["runId"] },
  description: "Cancel a Workflow run. A run that already ended keeps its status.",
  input: v.object({ runId, workflow: v.optional(name) }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "workflow.cancel",
  run: async input => (await runtime()).runWorkflowOperation("cancel", input),
  report: (_output, input) => `Cancelled the Workflow run ${input.runId}.`,
})

const pause = defineWorkflowOperation<{ runId: string, workflow?: string }, WorkflowRunResult>({
  cli: { positional: ["runId"] },
  description: "Pause a Workflow run at its next step. Hosts that cannot pause fail with WORKFLOW_OPERATION_UNSUPPORTED.",
  input: v.object({ runId, workflow: v.optional(name) }),
  kind: "write",
  mcp: { catalog: true },
  name: "workflow.pause",
  run: async input => (await runtime()).runWorkflowOperation("pause", input),
  report: (_output, input) => `Paused the Workflow run ${input.runId}.`,
})

const resume = defineWorkflowOperation<{ runId: string, workflow?: string }, WorkflowRunResult>({
  cli: { positional: ["runId"] },
  description: "Resume a paused Workflow run. Hosts that cannot pause fail with WORKFLOW_OPERATION_UNSUPPORTED.",
  input: v.object({ runId, workflow: v.optional(name) }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  name: "workflow.resume",
  run: async input => (await runtime()).runWorkflowOperation("resume", input),
  report: (_output, input) => `Resumed the Workflow run ${input.runId}.`,
})

const restart = defineWorkflowOperation<{ runId: string, workflow?: string }, WorkflowRunResult>({
  cli: { positional: ["runId"] },
  description: "Run a Workflow again from the start, with the same id and payload. The stored step results are dropped. Hosts that cannot restart fail with WORKFLOW_OPERATION_UNSUPPORTED.",
  input: v.object({ runId, workflow: v.optional(name) }),
  invoke: true,
  kind: "destructive",
  mcp: { catalog: true },
  name: "workflow.restart",
  run: async input => (await runtime()).runWorkflowOperation("restart", input),
  report: (_output, input) => `Restarted the Workflow run ${input.runId}.`,
})

const sendEvent = defineWorkflowOperation<{ payload?: unknown, runId: string, type: string, workflow?: string }, WorkflowSendEventResult>({
  cli: { format: ({ id }) => `Sent the event to run ${id}.\n`, positional: ["runId", "type", "payload"] },
  description: "Send an event to a Workflow run, for `step.waitForEvent()`. `type` is the event type that the step waits for. The payload is any JSON value.",
  input: v.object({ payload: v.optional(v.unknown()), runId, type: v.pipe(v.string(), v.check(value => value.trim() !== "", "Pass the event type.")), workflow: v.optional(name) }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  maxRequestBytes,
  name: "workflow.send-event",
  run: async input => (await runtime()).runWorkflowOperation("send-event", input),
  report: (_output, input) => `Sent the event ${input.type} to the Workflow run ${input.runId}.`,
})

function formatBatch({ errors, runs }: WorkflowBatchRunResult): string {
  return [
    ...(runs.length ? [table([["RUN", "WORKFLOW", "STATUS"], ...runs.map(run => [run.id, run.workflow, run.status])])] : ["No runs started."]),
    ...errors.map(error => `Item ${error.index} failed: ${error.code} ${error.message}`),
    "",
  ].join("\n")
}

function formatList({ cursor, runs }: WorkflowListResult): string {
  return [
    runs.length === 0 ? "No runs." : table([["RUN", "STATUS", "CREATED AT", "COMPLETED AT"], ...runs.map(run => [run.id, run.status, run.createdAt ?? "-", run.completedAt ?? "-"])]),
    ...(cursor ? [`Older runs: --cursor ${cursor}`] : []),
    "",
  ].join("\n")
}

function json(value: unknown): string {
  return JSON.stringify(value ?? null, null, 2)
}

function stepLines(steps: WorkflowRunDetailView["steps"] | undefined): string[] {
  if (!steps) return []
  if (!steps.length) return ["Steps: none"]
  return ["Steps:", table([
    ["STEP", "STATUS", "STARTED AT", "COMPLETED AT", "ERROR"],
    ...steps.map(step => [step.name, step.status, step.startedAt, step.completedAt ?? "-", step.error?.message ?? "-"]),
  ])]
}

function formatRun({ run }: { run: WorkflowRunView & Partial<Pick<WorkflowRunDetailView, "steps">> }): string {
  return [
    `Run: ${run.id}`,
    `Workflow: ${run.workflow}`,
    `Status: ${run.status}`,
    `Driver: ${run.driver}`,
    ...(run.createdAt ? [`Created at: ${run.createdAt}`] : []),
    ...(run.startedAt ? [`Started at: ${run.startedAt}`] : []),
    ...(run.completedAt ? [`Completed at: ${run.completedAt}`] : []),
    ...(run.error ? [`Error: ${run.error.code ? `${run.error.code} ` : ""}${run.error.message}`] : []),
    ...stepLines(run.steps),
    ...(run.status === "completed" ? ["Result:", json(run.result)] : []),
    "",
  ].join("\n")
}

const runsClear = defineWorkflowOperation<Record<string, never>, WorkflowRunsClearResult>({
  cli: { command: ["workflow", "runs", "clear"], format: ({ cleared }) => `Cleared ${cleared} ${cleared === 1 ? "run" : "runs"}.\n` },
  description: "Remove the inline Workflow runs that `vite dev` recorded. Stored OpenWorkflow runs stay. Outside `vite dev` it fails with WORKFLOW_RUNS_UNAVAILABLE.",
  input: v.strictObject({}),
  kind: "destructive",
  mcp: { catalog: true },
  name: "workflow.runs-clear",
  run: async () => (await runtime()).clearWorkflowRuns(),
  report: output => `Removed ${output.cleared} inline Workflow ${output.cleared === 1 ? "run" : "runs"}.`,
})

/**
 * The `workflow.*` operations: one for each method of `useWorkflow(name)`, and the run history of `vite dev`. The Console,
 * `vitehub workflow`, and agents run them.
 */
export const workflowOperations: readonly AnyOperation[] = [start, startBatch, get, list, cancel, pause, resume, restart, sendEvent, runsClear]

export type { WorkflowBatchRunResult, WorkflowListResult, WorkflowListStatus, WorkflowRunDetailView, WorkflowRunResult, WorkflowRunsClearResult, WorkflowRunStepView, WorkflowRunView, WorkflowSendEventResult } from "./results.ts"
