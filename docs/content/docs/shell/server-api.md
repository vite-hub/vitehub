---
title: Shell server API
description: Import Shell APIs, share limits, analyze commands, and read Shell Observations.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `useShell` from `vite-hub/shell` | Create a Shell from a Workspace or a driver. |
| `sandboxShell` from `vite-hub/shell` | Create a Shell driver that runs commands in a Sandbox. |
| `analyzeShellCommand` from `vite-hub/shell` | Parse a command and return facts about it. |
| `createJustBashDriver` from `vite-hub/shell/providers/just-bash` | Run Bash-compatible commands in the `just-bash` runtime. |
| `createReadonlyWorkspaceFs`, `createWritableWorkspaceFs`, `workspaceMountPoint` from `vite-hub/shell/workspace` | Mount Workspace files in Shell drivers at `/workspace`. |
| `runWorkspaceInspectionCommand` from `vite-hub/shell/workspace` | Run a pre-checked, read-only Workspace inspection command. |
| `cleanWorkspaceShellPath`, `cleanWorkspaceMutationPath` from `vite-hub/shell/workspace` | Normalize Workspace paths for shell use. |

These entry points also export the Shell, Policy, Capabilities, Boundary, Observation, Driver, process, and Workspace filesystem types. Without `vite-hub`, import the same APIs from `@vite-hub/shell`, `@vite-hub/shell/providers/just-bash`, and `@vite-hub/shell/workspace`.

Workspace filesystem rules:

- A move to the same source and destination changes nothing. A missing source fails. A move into its own descendant fails before content changes.
- Redirection and `tee` keep binary output. Read, write, and append use Just Bash encoding options.
- `useShell({ workspace: useWorkspace(name, { mode: "write" }), mode: "write" })` takes the public writable Workspace directly and unwraps its `[error, data]` results. `createWritableWorkspaceFs()` takes a filesystem whose methods throw. Workspace writes can return revision receipts. The adapter waits for each write and returns `void` from `writeFile()` and `appendFile()`.
- Append creates a missing file. If reading an existing file fails, the append fails before content changes.

Custom drivers can return Shell Processes and Shell Observations as class instances. A Shell reads the process ID, command, and working directory from the driver handle when inspected. These fields are readonly. A failed read does not block process cleanup. A Shell keeps every declared observation field, also fields from getters.

`shell.boundary.execution` gives `isolation` (`in_process`, `process`, `provider_managed`, or `unknown`) and `model` (`virtual`, `host`, or `unknown`). `shell.boundary.resources.output` says whether the driver or the Shell runtime enforces output limits, or whether limits before buffering are unsupported.

## Share limits across commands

One Shell keeps one policy across many commands: call budget, output size, timeouts, and process budget.

```ts [server/tasks/inspect-docs.ts]
import { useShell } from 'vite-hub/shell'
import { useWorkspace } from 'vite-hub/workspace'

export async function inspect() {
  const shell = useShell({
    workspace: useWorkspace('docs'),
    policy: { maxOutputLength: 10_000, maxShellCalls: 4, timeout: '30s' },
  })

  try {
    return await shell.exec('pwd')
  }
  finally {
    await shell.close()
  }
}
```

`shell.startProcess()` starts a tracked background process when `shell.capabilities.processes` is `true`. Otherwise it returns `SHELL_OPERATION_UNSUPPORTED`. `shell.close()` stops tracked processes.

## Analyze commands

Command Analysis reports facts about a command before it runs. You make the final decision.

```ts [server/tasks/analyze-command.ts]
import { analyzeShellCommand } from 'vite-hub/shell'

const analysis = await analyzeShellCommand('rg TODO src')
// analysis.commands: ['rg'], analysis.hasPipelines: false, analysis.ok: true
```

`analyzeShellCommand(command, options?)` uses `sh-syntax`. It returns `ok`, `parser`, `commands`, an optional `error`, and flags for pipelines, redirects, heredocs, and command substitution. `ShellAnalyzeOptions` accepts `maxInputBytes` and `timeout`. `timeout` (default `"100ms"`) limits the parse. It does not include the first call's load of the WebAssembly parser.

Analysis does not enforce anything. The driver and your policy control what the command can do.

## Shell observation shape

| Field | Type | Description |
| --- | --- | --- |
| `event` | `ShellObservationEvent` | `command_finished`, `command_timed_out`, or `policy_denied`. |
| `exitCode` | `number or null` | Driver exit code, or `null` when no process exited. Policy denials use `126`. |
| `stdout` | `string` | Captured stdout. |
| `stderr` | `string` | Captured stderr. Policy denials put their message here. |
| `command` | `string` | Command that ran, when known. |
| `cwd` | `string` | Working directory, when known. |
| `durationMs` | `number` | Duration, when known. |
| `maxOutputLength` | `number` | Output limit, when set. |
| `outputTruncated` | `boolean` | Whether `maxOutputLength` cut the output. |
| `timedOut` | `boolean` | Whether the timeout ended the command. |
| `workspaceGuardrail` | `object` | Workspace inspection feedback: `broad_search`, `missing_path`, `no_match`, or `timeout`. |

Pass `signal` to `shell.exec()` to cancel driver work. Controlled `curl` passes it to its Source Request executor.

## Workspace filesystem

The Workspace filesystem has a virtual root at `/workspace`, which always exists. On a writable filesystem, a recursive `mkdir` of the root succeeds and changes nothing. Without `recursive`, it fails because the root exists.
