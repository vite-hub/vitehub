import type { RenameRow } from "./types.ts"

export const sandboxTaskRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "sandbox/task", name: "runSandboxTask", fix: "Use `useSandboxTask(name).run(payload, options)`. A failure returns the real code, such as `SANDBOX_TASK_TIMEOUT`, as `error.code`, not `SANDBOX_TASK_RUN_FAILED` with `error.data.code`." },
  { kind: "removed-export", module: "sandbox/task", name: "checkSandboxTask", fix: "Use `useSandboxTask(name).check({ signal })`. Its data has `provider`, `capabilities`, and `executionAuthority`." },
  { kind: "removed-export", module: "sandbox/task", name: "resolveSandboxTaskRunner", fix: "Use `useSandboxTask(name)`. `run()` returns `[error, data]` and does not throw. Read `executionAuthority` from the data of `check()`." },
  { kind: "removed-export", module: "sandbox/task", name: "SandboxTaskRunner", fix: "Use `SandboxTask`, the type of `useSandboxTask(name)`." },
  { kind: "renamed-option", module: "sandbox/task", call: "defineSandboxTask", from: "handler", to: "run" },
  { kind: "number-duration", module: "sandbox/task", call: "defineSandboxTask", argument: 0, option: "timeout", unit: "ms" },
]
