---
title: Sandbox
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Run commands, read files, and open ports in a Sandbox with one API on Vercel, Cloudflare, Docker, or your own host. Or run a package as a Task.
navigation.order: 1
icon: i-lucide-terminal-square
---

::product-hero{install="vitehub add sandbox" headline="Run isolated commands and code packages." tagline="Call `useSandbox()` from `vite-hub/sandbox` or `useSandboxTask()` from `vite-hub/sandbox/task` on Vercel, Cloudflare, or Docker."}
  :landing-demo{name="sandbox"}
::

## Use it when

| You need | Use |
| --- | --- |
| Isolated commands, npm dependencies, or untrusted packages | Sandbox |
| Bounded commands over Workspace files | [Shell](/docs/shell) |
| Long-lived work on one server | [Daemon](/docs/daemon) |

## Hosts

::support-matrix{rows="sandbox"}
::

[Compare Sandbox hosts](/docs/sandbox/hosts).

## What you get

- [Commands and streams](/docs/sandbox/commands): `exec()` returns `[error, result]`; `spawn()` streams a process with stdin and kill.
- [Typed Sandbox Tasks](/docs/sandbox/tasks): place packages in `server/sandbox-tasks/` and run them with `useSandboxTask(name).run()`.
- [Files and snapshots](/docs/sandbox/files): read, write, stream, list, and copy files; save snapshots to start warm.
- [Ports and HTTP](/docs/sandbox/ports): call `fetch(port, request)` or `expose()` to reach a server inside the Sandbox.
- [Agent Capability](/docs/sandbox/agent-capability): let an Agent run commands in an isolated Sandbox with explicit approval.

## Limits

- Default timeout is 5 minutes (Vercel Hobby: 45 minutes max, Pro: 24 hours max; Cloudflare `sleepAfter`: 6 hours max).
- Unread `spawn()` logs cap at 1 MiB per stream; stream file reads use 384 KiB chunks.
- Cloudflare allowlists up to 64 hostnames. Task installs time out after 5 minutes. `trusted-host` and Crabbox have no isolation.

See [Limits and errors](/docs/sandbox/limits-and-errors).

## Next

- [Open your first Sandbox](/docs/sandbox/get-started)
- [Run a Sandbox Task](/docs/sandbox/tasks)

::agent-only
Use `useSandbox()` from `vite-hub/sandbox` to run commands and file operations away from the server, or `useSandboxTask(name).run()` from `vite-hub/sandbox/task` for fixed packages in `server/sandbox-tasks/`. Install with `vitehub add sandbox` (or `pnpm add @vite-hub/sandbox`).

Only the Vercel, Cloudflare, and `container` drivers isolate code. `trusted-host` and Crabbox run trusted code only. Every method returns `[error, data]` and does not throw (except `SANDBOX_DRIVER_MISSING` on `useSandbox()`). Close the Sandbox in a `finally` block.

Read `sandbox.capabilities` before using `fetch`, `extend`, `setNetworkPolicy`, `snapshot`, `cpu`, `memory`, `networkPolicy`, or `credentials`. Unsupported calls return `SANDBOX_OPERATION_UNSUPPORTED` with `error.data.reason`.

On Netlify, set `sandbox: { tasks: { driver: 'vercel' } }` with Vercel credentials. Keep images, network policy (`'deny-all'` or hostname allowlist), timeouts, and secrets explicit. Prove one successful run, one timeout, and cleanup on the selected driver.
::
