---
title: Sandbox
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Run commands, read files, and open ports in a Sandbox with one API on Vercel, Cloudflare, Docker, or your own host. Or run a package as a Task.
navigation.order: 1
icon: i-lucide-terminal-square
---

::product-hero{install="vitehub add sandbox" headline="Run isolated commands and code packages." tagline="Enable Tasks to run packages with `useSandboxTask()`. Choose a driver to open sessions with `useSandbox()`."}
  :landing-demo{name="sandbox"}
::

For `useSandbox()`, follow [session setup](/docs/sandbox/get-started#install-and-choose-a-driver) to choose a driver.

## How it works

::how-it-works
### [Write a normal function](/docs/sandbox/tasks#define-a-task)

The Task is a package with its own npm dependencies and no special imports.

```ts [server/sandbox-tasks/pixels/index.ts] {4} fragment
export default async function count(
  { width, height }: ImageSize,
) {
  return { pixels: width * height }
}
```

| Input | Result |
| --- | --- |
| `{ "width": 1920, "height": 1080 }` | `{ "pixels": 2073600 }` |

### [Run it from a route](/docs/sandbox/tasks#run-a-sandbox-task)

The function runs in a Sandbox, not in your server. A failure is a value.

```ts [server/api/pixels.post.ts] {1} fragment
const [error, pixels] = await useSandboxTask('pixels').run(input)

// A failed or timed-out run answers with an error status
if (error)
  return toResponse(error)
return pixels
```

| Run | Answer |
| --- | --- |
| Finishes in time | `200` `{ "pixels": 2073600 }` |
| Passes the `30s` timeout | `504` `SANDBOX_TASK_TIMEOUT` |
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
