---
title: Shell
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Run shell commands from server code on files you choose, with limits on commands, output, and time.
navigation.order: 1
icon: i-lucide-terminal
---

::product-hero{install="pnpm add @vite-hub/shell" headline="Run bounded shell commands on chosen files." tagline="Call `useShell()` from `vite-hub/shell` to run allowlisted commands like `rg` over a Workspace in JavaScript."}
  :landing-demo{name="shell"}
::

## How it works

::how-it-works
### [List the commands](/docs/shell/configure#shell-options)

The shell sees one Workspace. `rm` is not in the list, so it fails.

```ts [server/utils/docs-shell.ts] {5} fragment
export function docsShell(policy = {}) {
  return useShell({
    workspace: useWorkspace('docs'),
    // The only commands it can run
    commands: ['ls', 'cat', 'rg'],
    policy: { timeout: '10s', maxOutputLength: 5_000, ...policy },
  })
}
```

| Command | Exit code | Output |
| --- | --- | --- |
| `ls` | `0` | `README.md intro.md` |
| `rm README.md` | `127` | `bash: rm: command not found` |

### [Run a command](/docs/shell/server-api#shell-observation-shape)

A command that fails is still a result. `error` means the shell itself failed.

```ts [server/api/search.get.ts] {1} fragment
const [error, result] = await docsShell().exec('rg auth .')
if (error) throw error
return {
  exitCode: result.exitCode,
  output: result.stdout,
}
```

| Search | `error` | `exitCode` | `output` |
| --- | --- | --- | --- |
| Finds a match | `undefined` | `0` | `README.md:1:# ViteHub auth` |
| Finds nothing | `undefined` | `1` | Empty |
::

## Use it when

| You need | Use |
| --- | --- |
| Allowlisted shell commands over Workspace files in JavaScript | Shell |
| Isolated machines, npm dependencies, or untrusted code | [Sandbox](/docs/sandbox) |
| Direct file reads and writes without a shell | [Workspace](/docs/workspace) |

## Hosts

| Driver | Hosts |
| --- | --- |
| Just Bash | Every host; runs in-process, with no plugin. |
| Sandbox | Depends on the [Sandbox provider](/docs/sandbox/hosts). |

[Compare Shell drivers](/docs/shell/hosts).

## Limits

- In Just Bash, an ordinary command missing from the allowlist exits `127` (command not found). Policy denials and interpreter limits exit `126`; interpreter deadlines exit `124`.
- `just-bash` runs in-process (not an OS isolate) and buffers full output before `maxOutputLength` truncation.
- Neither `just-bash` nor `sandboxShell()` supports background `processes` or `streaming`. Exhausting `maxShellCalls` returns `policy_denied`.

See [Limits and errors](/docs/shell/limits-and-errors).

## Next

- [Run a Shell command](/docs/shell/get-started)
- [Read the server API](/docs/shell/server-api)

::agent-only
Install `@vite-hub/shell` (and `@vite-hub/workspace` when mounting a Workspace). Import `useShell`, `sandboxShell`, and `analyzeShellCommand` from `vite-hub/shell`. Import `createJustBashDriver` from `vite-hub/shell/providers/just-bash`. Shell has no Vite plugin or host config.

Pass either `workspace` (mounted read-only at `/workspace` by default) or `driver`. With `workspace`, set `commands` on `useShell()`. With an explicit Just Bash driver, set `commands` and any `networkGrants` on `createJustBashDriver()`. Neither option configures `sandboxShell()`. Set `policy: { timeout, maxOutputLength, maxShellCalls }` to bound the Shell. `exec()` returns `[error, observation]`; non-zero exit codes and `policy_denied` are observations, not `error`.

Use `executionLimitProfile: 'hardened'` and `executionLimits` on `createJustBashDriver()` to cap loops and command counts. Just Bash buffers full command and Source responses before truncating to `maxOutputLength`. Check an allowed command, an ordinary omitted command (exit `127`), an explicit policy denial (exit `126`), a timeout, cancellation via `AbortSignal`, and `close()`.
::
