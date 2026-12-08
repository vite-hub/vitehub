# @vite-hub/shell

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Shell" src="https://img.shields.io/static/v1?label=Shell&amp;message=controlled+runtime&amp;color=blue">
</p>

`@vite-hub/shell` gives server code structured command analysis and execution with explicit filesystem, network, process, and timeout boundaries.

Applications that only need an Agent to inspect or edit its Workspace usually use the `workspaceShell()` Capability from `@vite-hub/agent/capabilities`. Install this owner package directly when you are building a Capability, Workspace adapter, or host integration.

## Install

```sh
pnpm add @vite-hub/shell
```

## Inspect a command

```ts
import { analyzeShellCommand } from "@vite-hub/shell";

const analysis = await analyzeShellCommand("rg TODO src");

console.log(analysis.commands); // ["rg"]
console.log(analysis.hasPipelines); // false
console.log(analysis.ok); // true
```

Analysis reports command names, pipelines, redirects, heredocs, and command substitution. It does not make a command safe to run. The caller's policy and the Shell driver remain the enforcement boundaries.

## Run against a Workspace

The built-in Just Bash driver executes Bash-compatible commands against the filesystem adapter you give it. This example mounts a ViteHub Workspace read-only, permits four inspection commands, and returns a structured observation.

```sh
pnpm add @vite-hub/shell @vite-hub/workspace
```

```ts
// server/tasks/search-docs.ts
import { useShell } from "@vite-hub/shell";
import { useWorkspace } from "@vite-hub/workspace";

export async function searchDocs() {
  const shell = useShell({
    workspace: useWorkspace("docs"),
    commands: ["cat", "ls", "pwd", "rg"],
    policy: { maxOutputLength: 10_000, maxShellCalls: 1, timeout: "30s" },
  });

  const [error, observation] = await shell.exec("rg auth .");
  if (error) throw error;
  return observation;
}
```

`shell.exec()` returns `[error, observation]`. The observation has `event`, `exitCode`, `stdout`, and `stderr`. A non-zero exit code is an observation, not an error. This Shell has no network access, background processes, or interactive processes, and it cannot write to the Workspace. Pass `mode: "write"` with a writable Workspace to allow writes. Read `shell.capabilities` for what it can do, and call `shell.close()` when you are done.

`useShell()` takes the `useWorkspace()` handle, whose methods return `[error, data]`. It unwraps each result for the commands. For writable access, pass `useWorkspace(name, { mode: "write" })` and `mode: "write"`. `createWritableWorkspaceFs()` and `createReadonlyWorkspaceFs()` take a filesystem whose methods throw. The writable adapter accepts writes that return revision receipts. Its `writeFile()` and `appendFile()` methods wait for the write and return `void`.

## Drivers and boundaries

- `@vite-hub/shell/providers/just-bash` runs selected commands in `just-bash` against a supplied filesystem adapter.
- `sandboxShell(useSandbox())` runs each command with `sh -c` in a Sandbox. It takes any `CommandRunner` from `@vite-hub/runtime/execution`.
- A custom `ShellDriver` declares its boundary and implements execution for another host.

Custom drivers can return Shell Processes as class instances. A Shell reads the process ID, command, and working directory from the driver handle when inspected. These public metadata fields are readonly. A failed metadata read does not prevent process cleanup.

Shell policy can bound calls, processes, output size, and timeouts. A declared boundary describes the driver contract; it is not proof of operating-system isolation. Use [Sandbox](https://vitehub.dev/docs/sandbox) when work needs provider-managed isolation.

`runtime.boundary.execution` and `runtime.boundary.resources` expose the driver's execution model and resource controls. The Just Bash driver runs in a virtual in-process filesystem and truncates completed output before it creates a Shell Observation. It buffers the full result first, so this is not an execution memory limit. Pass an `AbortSignal` to `exec()` to cancel the command and any controlled Source request it starts.

Custom drivers can return Shell Observations as class instances. A Shell preserves every declared observation field, including fields exposed through getters.

The Workspace filesystem has a virtual root at `/workspace`. Root existence checks return true. On a writable filesystem, recursive directory creation at the root succeeds without changing the Workspace. Creating the root without `recursive` fails because it already exists. `/dev/null` is the only path outside `/workspace` that commands can use: reads return nothing, writes are discarded on read-only and writable filesystems, and directory operations on it are rejected.

Directory paths may end in `/`. Listing or copying `models/` preserves each child's full name, just as `models` does.

The Just Bash `commands` list also applies to controlled `curl` requests. A Source network grant permits access to its declared target, but `curl` must still be included when you configure a command list.

The driver copies the command list at creation. Later changes to the supplied list do not change its permissions or network boundary.

Pass `executionLimits` or `executionLimitProfile: "hardened"` to bound Just Bash interpreter work such as loop iterations, command count, and retained bytes. Both options pass through to Just Bash and are copied at creation. Controlled `curl` runs as a Just Bash command through Source network grants, so interpreter output limits and command deadlines apply, including in pipelines and substitutions. Interpreter deadlines, Shell timeouts, and Shell cancellation abort the signal forwarded to the Source request. The Source executor must honor that signal. `maxOutputLength` truncates returned output characters. Source responses are buffered before interpreter output checks and Shell truncation; enforce response byte or memory limits while reading the response in the Source executor.

The writable Workspace filesystem leaves content unchanged when a move resolves to the same source and destination. Missing sources fail. It rejects moves into descendants before changing content.

Workspace filesystem adapters preserve binary output from redirection and `tee`. Their read, write, and append methods honor Just Bash encoding options.

Just Bash defaults to `/workspace`. A driver `cwd` changes that default, and an `exec` `cwd` takes precedence. The driver reports the selected directory in its observations. Set `cwd` for a custom filesystem with another root.

Appending creates an absent Workspace file. A read failure for an existing file fails the append before changing its content.

## Use with Agents

`workspaceShell()` in [`@vite-hub/agent`](../agent/README.md) exposes scoped shell work through an Agent Capability. It attaches Workspace Scope, Shell policy, metadata, and tools to the Agent Definition; do not expose an unrestricted raw runtime to a model.

Built on [just-bash](https://www.npmjs.com/package/just-bash) for the built-in Shell driver and [sh-syntax](https://www.npmjs.com/package/sh-syntax) for command analysis.

Read the complete [Shell guide](https://vitehub.dev/docs/shell), the [Workspace shell Capability](https://vitehub.dev/docs/workspace/agent-capability), and the [official Capabilities guide](https://vitehub.dev/docs/agents/capabilities/official).
