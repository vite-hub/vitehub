---
title: Sandbox
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Run commands, read files, and open ports in a Sandbox with one API on Vercel, Cloudflare, Docker, or your own host. Or run a package as a Task.
navigation.order: 1
icon: i-lucide-terminal-square
---

::product-hero{install="vitehub add sandbox" headline="Run isolated commands and code packages." tagline="Open a session with `useSandbox()` or run packages with `useSandboxTask()`. `vitehub add sandbox` enables Tasks."}
  :landing-demo{name="sandbox"}
::

For `useSandbox()`, follow [session setup](/docs/sandbox/get-started#install-and-choose-a-driver) to choose a driver.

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
- [Agent Capability](/docs/sandbox/agent-capability): let an Agent run allowlisted commands in an isolated Sandbox.

## Limits

- Vercel sessions default to 5 minutes (Hobby: 45 minutes max, Pro: 24 hours max).
- Cloudflare `sleepAfter` limits idle time, not command time (5 minutes by default, 6 hours max).
- Tasks on Vercel and Cloudflare default to 5 minutes. On Vercel, leave 30 seconds for session setup (Hobby Task maximum: 44 minutes 30 seconds).
- Vercel and Cloudflare cap unread `spawn()` logs at 1 MiB per stream.

See [Limits and errors](/docs/sandbox/limits-and-errors).

## Next

- [Open your first Sandbox](/docs/sandbox/get-started)
- [Run a Sandbox Task](/docs/sandbox/tasks)

::agent-only
Use `useSandbox()` from `vite-hub/sandbox` for sessions. Install `@vite-hub/sandbox` and [choose a driver](/docs/sandbox/get-started#install-and-choose-a-driver). On plain Node with Docker, set `sandbox: { driver: 'container' }`. Use `vitehub add sandbox` to enable Tasks and `useSandboxTask(name).run()` from `vite-hub/sandbox/task` to run packages in `server/sandbox-tasks/`.

Only the Vercel, Cloudflare, and `container` drivers isolate code. `trusted-host` and Crabbox run trusted code only. Operations such as `exec()` and `destroy()` return `[error, data]`. `useSandbox()` throws `SANDBOX_DRIVER_MISSING` if no driver is available. Call `close()` in `finally`: it returns `Promise<void>` and can reject if provider cleanup fails.

Read `sandbox.capabilities` before using `fetch`, `extend`, `setNetworkPolicy`, `snapshot`, `cpu`, `memory`, `networkPolicy`, or `credentials`. Unsupported calls return `SANDBOX_OPERATION_UNSUPPORTED` with `error.data.reason`.

On Netlify, set `sandbox: { tasks: { driver: 'vercel' } }` with Vercel credentials. Keep images, network policy (`'deny-all'` or hostname allowlist), timeouts, and secrets explicit. Prove one successful run, one timeout, and cleanup on the selected driver.
::
