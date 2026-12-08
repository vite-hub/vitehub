import type { RenameRow } from "./types.ts"

const removedTypes: readonly (readonly [string, string])[] = [
  ["ShellRuntime", "Use `Shell`, the type that `useShell()` returns."],
  ["ShellSession", "Use `Shell`. One Shell keeps one policy across commands, and `dispose()` is `close()`."],
  ["CreateShellRuntimeOptions", "Use `UseShellOptions`."],
  ["CreateShellSessionOptions", "Use `UseShellOptions`. Pass `policy` and `env` to `useShell()`."],
  ["ShellRuntimeExecOptions", "Use `ShellExecOptions` for `shell.exec()`, or `ShellDriverExecOptions` in a custom driver."],
  ["ShellSessionPolicy", "Use `ShellPolicy`. Its `timeout` is a duration, such as `\"30s\"`."],
]

export const shellRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "shell", name: "createShellRuntime", fix: "Use `useShell({ workspace, mode })` for a Workspace, or `useShell({ driver, policy })`. `exec()` returns `[error, observation]`, `createSession({ policy })` is a new `useShell({ policy })`, `dispose()` is `close()`, and `policy.timeout` is a duration, such as `\"30s\"`." },
  ...removedTypes.map(([name, fix]): RenameRow => ({ kind: "removed-export", module: "shell", name, fix })),
]
