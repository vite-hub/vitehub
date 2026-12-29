---
title: Daemon
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Run long-lived server work, such as a stream reader, on one server of a deployment, with state that survives restarts and deploys.
navigation.order: 1
icon: i-lucide-activity
---

::product-hero{install="vitehub add daemon" headline="Run long-lived work on one server." tagline="Define files in `server/daemons/` with `defineDaemon()` from `vite-hub/daemon`. One server runs each Daemon and resumes its state."}
  :landing-demo{name="daemon"}
::

## How it works

::how-it-works
### [Save the cursor](/docs/daemon/server-api#keep-state)

The state survives restarts and deploys.

```ts [server/daemons/stream-reader.ts] {4} fragment
let cursor = (await state.get())?.cursor ?? 0
for await (const _ of setInterval(2000, undefined, { signal })) {
  cursor += 1
  await state.set({ cursor })
}
```

| Daemon | State |
| --- | --- |
| `stream-reader` | `{ "cursor": 5 }` |

### [Continue on another server](/docs/daemon/hosts#run-several-servers)

Servers with one shared Database run one copy. A crash skips `onStop()`.

```ts [server/daemons/stream-reader.ts] {2} fragment
let cursor = (await state.get())?.cursor ?? 0
onStop(() => console.log(`${name} stopped at ${cursor}`))
```

| Event | Result |
| --- | --- |
| Deploy on Node | Logs `stream-reader stopped at 5` |
| Server crash | Another server starts at `5` in about 30 seconds |
::

## Use it when

| You need | Use |
| --- | --- |
| Long-lived work, such as a stream reader | Daemon |
| Cron triggers | [Schedule](/docs/schedule) |
| Jobs that finish | [Queue](/docs/queue) |

## Hosts

::support-matrix{rows="daemon"}
::

[Compare Daemon hosts](/docs/daemon/hosts).

## Limits

- The demo uses a local SQLite file, for one server. For several servers, set `connection` in the [Database Definition](/docs/database/configure#database-definition-options) to one remote Database.
- State holds up to 64 KB (65536 bytes). Default `shutdownTimeout` is 25 seconds; set Docker `stop_grace_period` to 30 seconds.
- Heartbeats write every 10 seconds. After 30 seconds without one, status reports `stopped`; this does not stop the Daemon or release its Lease.
- Cloudflare Durable Objects stop on deploy without `onStop()`. Vercel uses one container per Daemon, production only (8 GB max; Hobby: 5 CPU hours, 420 GB-hours monthly). Netlify and Deno fail builds.

## Next

- [Run a stream reader](/docs/daemon/get-started)
- [Read the server API](/docs/daemon/server-api)
- [vitehub.fyi](https://github.com/vite-hub/vitehub-fyi) reads Bluesky’s firehose on Cloudflare, Vercel, and Docker.

::agent-only
Use Daemon for work that must stay on and has no end, such as a stream reader or a socket client. Use Schedule for clock triggers and Queue for jobs that finish.

Install with `vitehub add daemon` (or `pnpm add @vite-hub/daemon`) and define files in `server/daemons/` using `defineDaemon()` from `vite-hub/daemon`. Import `listDaemons`, `getDaemon`, and `restartDaemon` from `vite-hub/daemon/runtime`.

Keep `run()` pending until `signal` aborts. Store a cursor in `state` and read it at the start, so a restart or a takeover continues where the last holder stopped. With a Default Database on Node or Vercel, pass `{ transaction: tx }` to `state.set()` to commit the cursor with your rows. Make the work idempotent, because a new holder can start before an old holder that lost its Lease finishes `onStop()`.

Set `instances: 0` or `disabled()` to keep a Daemon off on a deployment. On Vercel, add a remote Database and run `VITEHUB_HOST=vercel VITEHUB_HOST_SOURCE=cli pnpm exec vitehub prepare`, then commit `vercel.json`, `Dockerfile.vitehub`, and `Dockerfile.vitehub.dockerignore`.

Prove one start, one restart with `vitehub daemon restart <name>`, and a stop. Read `vitehub daemon get <name> --json` for `status`, `restarts`, `lastError`, and `state` in `output`.
::
