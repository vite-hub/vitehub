import type { RenameRow } from "./types.ts"

export const sandboxTaskRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "sandbox/task", name: "runSandboxTask", fix: "Use `useSandboxTask(name).run(payload, options)`. A failure returns the real code, such as `SANDBOX_TASK_TIMEOUT`, as `error.code`, not `SANDBOX_TASK_RUN_FAILED` with `error.data.code`." },
  { kind: "removed-export", module: "sandbox/task", name: "checkSandboxTask", fix: "Use `useSandboxTask(name).check({ signal })`. Its data has `driver`, `capabilities`, and `executionAuthority`." },
  { kind: "removed-export", module: "sandbox/task", name: "resolveSandboxTaskRunner", fix: "Use `useSandboxTask(name)`. `run()` returns `[error, data]` and does not throw. Read `executionAuthority` from the data of `check()`." },
  { kind: "removed-export", module: "sandbox/task", name: "SandboxTaskRunner", fix: "Use `SandboxTask`, the type of `useSandboxTask(name)`." },
  { kind: "removed-export", module: "sandbox/task", name: "readRequestPayload", fix: "Read the request body in the route with `await readBody(event)` or `await event.req.json()`, then pass it as the payload of `useSandboxTask(name).run(payload)`." },
  { kind: "removed-export", module: "sandbox/task", name: "readValidatedPayload", fix: "Validate the payload in the route with a Standard Schema before you call `useSandboxTask(name).run(payload)`." },
  { kind: "removed-export", module: "sandbox/task", name: "AgentSandboxTaskConfig", fix: "Use `SandboxTaskConfig`." },
  { kind: "renamed-option", module: "sandbox/task", call: "defineSandboxTask", from: "handler", to: "run" },
  { kind: "number-duration", module: "sandbox/task", call: "defineSandboxTask", argument: 0, option: "timeout", unit: "ms" },
  { kind: "renamed-result-field", module: "sandbox/task", use: "useSandboxTask", calls: ["check"], from: "provider", to: "driver" },
  { kind: "renamed-option", module: "", call: "vitehub", from: "sandboxTask", to: "sandbox.tasks" },
]
