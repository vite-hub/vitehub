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

## User reference

- [Shell configuration](https://vitehub.dev/docs/shell/configure) for `useShell()`, `sandboxShell()`, `createJustBashDriver()`, `executionLimits`, `executionLimitProfile: "hardened"`, controlled `curl`, `shell.boundary`, `shell.capabilities`, and policy/exec options.
- [Shell server API](https://vitehub.dev/docs/shell/server-api) for public imports, Workspace filesystem adapters (`createReadonlyWorkspaceFs()`, `createWritableWorkspaceFs()`), `analyzeShellCommand()`, and Shell Observation fields.
- [Shell limits and errors](https://vitehub.dev/docs/shell/limits-and-errors) for call budgets, buffering, and `AbortSignal` rules.
- [Sandbox](https://vitehub.dev/docs/sandbox) when work needs provider-managed isolation, and [Workspace shell Capability](https://vitehub.dev/docs/workspace/agent-capability) / [official Capabilities](https://vitehub.dev/docs/agents/capabilities/official) for Agents.

## Contributor contracts

- **Driver boundary and allowlist immutability**: `runtime.boundary.execution` and `runtime.boundary.resources` expose the driver's execution model and resource controls. Later changes to the supplied command list do not change permissions or the network boundary.
- **Virtual `/dev/null` and trailing slashes**: `/dev/null` is the only path outside `/workspace` that commands can use: reads return nothing, writes are discarded on read-only and writable filesystems, and directory operations on it are rejected. Directory paths may end in `/`: listing or copying `models/` preserves each child's full name, just as `models` does.
- **Source response limits**: Source responses are buffered before output checks and truncation, so enforce byte or memory limits in the Source executor while it reads the response.
- **Agents**: `workspaceShell()` in [`@vite-hub/agent`](../agent/README.md) exposes scoped shell work through an Agent Capability; do not expose an unrestricted raw runtime to a model.

Built on [just-bash](https://www.npmjs.com/package/just-bash) for the built-in Shell driver and [sh-syntax](https://www.npmjs.com/package/sh-syntax) for command analysis. Read the complete [Shell guide](https://vitehub.dev/docs/shell).
