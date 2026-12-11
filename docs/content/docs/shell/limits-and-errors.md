---
title: Shell limits and errors
description: Shell call budget, background process, and command allowlist limits, and checks before production.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

- After `maxShellCalls` runs out, `exec()` returns a `policy_denied` observation instead of throwing.
- `startProcess()` returns `[error, undefined]` when the driver does not support background processes, the Shell reaches `maxProcesses`, or the Shell is closed.
- On a closed Shell, `exec()` returns a `policy_denied` observation.
- Just Bash's `commands` allowlist also gates controlled `curl`. A network grant cannot enable `curl` if the allowlist omits it, and an empty list disables it.
- Controlled `curl` runs anywhere Bash runs a command (pipelines, `&&`, `$(...)`). The Shell checks each call against visible Source Request descriptors; one denied call marks the whole observation `policy_denied`.
- Just Bash copies the command allowlist at creation time, so mutating your array later has no effect.

## Production checks

Set command, filesystem, network, process, streaming, and timeout access before you run commands. A Shell Network Grant allows only the network access it names.

Use a read-only Workspace filesystem unless the caller must write. Set `maxOutputLength` and `timeout` on every runtime that handles untrusted input.

> [!WARNING]
> Just Bash buffers the full command or Source response, then truncates it. So `maxOutputLength` does not limit memory. Its output boundary reports `unsupported` for limits before buffering.

Use an `AbortSignal` tied to the request or Agent Invocation that owns the command. Drivers must pass it to their own work. The Just Bash `curl` path passes it to the Source Request executor and keeps the caller's abort reason.
