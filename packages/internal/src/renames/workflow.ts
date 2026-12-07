import type { RenameRow } from "./types.ts"

export const workflowRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "workflow", name: "startWorkflow", fix: "Use `useWorkflow(name).start(payload)`." },
  { kind: "removed-export", module: "workflow", name: "getWorkflowRun", fix: "Use `useWorkflow(name).get(runId)`." },
  { kind: "removed-export", module: "workflow", name: "cancelWorkflow", fix: "Use `useWorkflow(name).cancel(runId)`." },
  { kind: "removed-export", module: "workflow", name: "resumeWorkflow", fix: "Use `useWorkflow(name).resume(runId)` for a paused run, or `useWorkflow(name).sendEvent(runId, { type, payload })` to wake a run that waits for an event." },
  { kind: "removed-export", module: "workflow", name: "deferWorkflow", fix: "Use `useWorkflow(name).defer(payload)`." },
  { kind: "removed-export", module: "workflow", name: "createWorkflow", fix: "Use `defineWorkflow({ schema, run(event, step) { ... } })` in `server/workflows/<name>/index.ts`." },
  { kind: "removed-export", module: "workflow", name: "createSignal", fix: "Use `step.waitForEvent(name, { type })` in the Workflow and `useWorkflow(name).sendEvent(runId, { type, payload })` to send it." },
  { kind: "removed-option", module: "workflow", call: "defineWorkflow", name: "handler", fix: "Rename `handler` to `run(event, step)`. The Workflow input is `event.payload`." },
  { kind: "removed-option", module: "workflow", call: "defineWorkflow", name: "native", fix: "Delete `native`. ViteHub runs the same `run(event, step)` on every host, and `useWorkflow(name).capabilities` tells which operations the host supports." },
  { kind: "removed-option", module: "workflow", call: "defineWorkflow", name: "rootStep", fix: "Delete `rootStep`. Put the code in `run(event, step)` and wrap each unit of work in `step.do(name, fn)`." },
  { kind: "renamed-result-field", module: "workflow", use: "useWorkflow", calls: ["list"], from: "runs", to: "items" },
  { kind: "renamed-result-field", module: "workflow", use: "useWorkflow", calls: ["start", "get", "cancel", "pause", "resume", "restart"], from: "provider", to: "driver" },
  { kind: "number-duration", module: "workflow", call: "step.sleep", argument: 1, unit: "ms" },
  { kind: "number-duration", module: "workflow", call: "step.do", argument: 1, option: "timeout", unit: "ms" },
  { kind: "number-duration", module: "workflow", call: "step.waitForEvent", argument: 1, option: "timeout", unit: "ms" },
]
