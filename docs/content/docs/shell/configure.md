---
title: Shell configuration
description: Choose a Shell driver and set the Shell, policy, and exec options that control what commands can run.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Drivers

A Shell driver implements `ShellDriver`. Shell has no Vite plugin and generates no host files.

| Driver | Configure with | Boundary |
| --- | --- | --- |
| Just Bash | `createJustBashDriver({ fs, commands?, cwd?, executionLimits?, executionLimitProfile?, networkGrants? })` | Runs `just-bash` on the filesystem adapter you give it. Network is off unless you pass `networkGrants`. No background or interactive processes. Output callbacks run once, after the command ends. |
| Sandbox | `sandboxShell(useSandbox())` from `vite-hub/shell` | Runs each command with `sh -c` through `exec()` of the Sandbox, It can write files. The Sandbox gets the timeout, and the Shell also aborts the command when the timeout ends. The boundary reports unknown isolation, because isolation depends on the Sandbox driver. No background processes. Output callbacks run once, after the command ends. An error of the Sandbox, such as `SANDBOX_COMMAND_FAILED`, keeps its code. |
| Custom | A `ShellDriver` object | Implement `boundary`, `exec`, and optional `analyze` and `startProcess`. |

```ts fragment
const shell = useShell({ driver: sandboxShell(useSandbox()), policy: { timeout: "30s" } })
const [error, observation] = await shell.exec("pnpm test")
```

`sandboxShell()` takes any object with the `exec()` of `CommandRunner` from `@vite-hub/runtime/execution`.

| Capability | `just-bash` | `sandbox` |
| --- | --- | --- |
| `processes` | No | No |
| `streaming` | No | No |
| `write` | Yes, with `mode: "write"` | Yes |

Each `false` value has a reason in `inspectCapabilities(shell.capabilities)`. The driver spec in `packages/shell/test/conformance` runs on both drivers.

Without `cwd`, Just Bash starts in `/workspace`. A driver `cwd` sets the default directory, and an `exec` `cwd` wins over it. Observations report the directory used, also for controlled curl and timeout results. Set `cwd` when your custom filesystem uses another root.

`executionLimits` and `executionLimitProfile` go to the Just Bash interpreter. They limit work that a timeout cannot stop cheaply: loop iterations, command count, call depth, jq/awk/sed iterations, file traversal, and retained bytes. `executionLimitProfile: "hardened"` picks the stricter Just Bash preset, and `executionLimits` values override it. A resource limit exits with code 126 and names the limit in stderr. A deadline exits with code 124. The driver copies both options when you create it.

```ts fragment
const driver = createJustBashDriver({
  fs,
  executionLimitProfile: "hardened",
  executionLimits: { maxLoopIterations: 10_000, maxCommandCount: 5_000 },
})
```

Controlled `curl` is a Just Bash command that goes through the Source network grant, also in pipelines and substitutions. Interpreter limits apply to its output and deadline. Interpreter deadlines, Shell timeouts, and Shell cancellation abort the signal passed to the Source request, and the Source executor must respect it. `maxOutputLength` cuts the output to that many characters.

> [!WARNING]
> Source responses are buffered before output checks and truncation. The Source executor must limit response bytes or memory while it reads.

Read `shell.boundary` to see what the driver declares: CWD, env, filesystem mount point and write access, network, background and interactive processes, streaming, timeout enforcement, execution model, and output limits. These are declarations for inspection. They do not make an in-process driver an OS isolate. When a driver declares `timeout.enforcedBy: "runtime"`, the runtime enforces the timeout: The time starts when the call starts, so driver startup counts. `exec()` returns `command_timed_out` and aborts the driver signal. `startProcess()` returns `SHELL_R0024` if the process does not start in time, and the runtime stops the process if the driver returns it later. A started background process is stopped when the time ends.

To run Shell calls in another runtime, implement a custom `ShellDriver`.

Read `shell.capabilities` to see what the Shell can do: `processes`, `streaming`, and `write`. Each `false` value has a reason in `capabilities.reasons`. A call that needs a missing capability returns `SHELL_OPERATION_UNSUPPORTED`.

## Shell options

| Option | Type | Description |
| --- | --- | --- |
| `workspace` | `Workspace` or `Workspace["fs"]` | Workspace to mount at `/workspace` with Just Bash. Use this or `driver`. |
| `mode` | `"read"` or `"write"` | Workspace access. Default `"read"`. `"write"` needs a writable Workspace. |
| `commands` | `string[]` | Just Bash commands to allow, with `workspace`. |
| `cwd` | `string` | Start directory, with `workspace`. Default `/workspace`. |
| `driver` | `ShellDriver` | Custom driver. Use this or `workspace`. |
| `policy` | `ShellPolicy` | Limits for every call on this Shell. |
| `env` | `Record<string, string>` | Command environment. `exec` values win. |

`shell.exec(command, options?)` returns `[error, observation]`. `error` is set when the driver fails or an option is not valid. `shell.close()` stops tracked processes. After `close()`, `exec()` returns a `policy_denied` observation.

## Policy and exec options

| Option | Type | Applies to | Description |
| --- | --- | --- | --- |
| `maxOutputLength` | `number` | `policy`, `exec` | Character limit (zero or more) for stdout and stderr. When both are set, the lower one applies. |
| `maxShellCalls` | `number` | `policy` | Most `exec()` calls on one Shell. |
| `maxProcesses` | `number` | `policy` | Most tracked background processes, when the driver supports them. |
| `timeout` | `Duration` | `policy`, `exec` | Command timeout, such as `"30s"`. When both are set, the lower one applies. A number returns `RUNTIME_DURATION_INVALID`. |
| `signal` | `AbortSignal` | `exec` | Cancels the command and driver work, such as a controlled Source request. |
| `cwd` | `string` | `exec` | Working directory, when the driver supports CWD. |
| `stdin` | `string` | `exec` | Standard input, when the driver supports it. Just Bash passes it to the script. |
| `onStdout` | `function` | `exec` | Receives stdout. Streaming drivers send chunks. |
| `onStderr` | `function` | `exec` | Receives stderr. Streaming drivers send chunks. |
