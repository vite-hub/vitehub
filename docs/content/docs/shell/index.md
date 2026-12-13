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

## What you get

- [Command allowlists](/docs/shell/configure#drivers): Just Bash uses `commands` to select programs. Only an explicit Just Bash driver can take `networkGrants` to enable network access.
- [Workspace mounts](/docs/shell/server-api#workspace-filesystem): mount a Workspace at `/workspace`, read-only by default or writable with `mode: 'write'`.
- [Shared budgets](/docs/shell/server-api#share-limits-across-commands): cap `maxShellCalls`, `timeout`, and `maxOutputLength`, and pass an `AbortSignal` to cancel.
- [Static analysis](/docs/shell/server-api#analyze-commands): `analyzeShellCommand()` lists programs, pipelines, and redirects before execution.
- [Sandbox driver](/docs/shell/configure#drivers): wrap `useSandbox()` with `sandboxShell()` to run commands in a Sandbox.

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
