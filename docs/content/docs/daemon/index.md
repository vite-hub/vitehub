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

## Use it when

| You need | Use |
| --- | --- |
| Work that stays on, such as a stream reader or socket client | Daemon |
| Code that runs on a cron clock | [Schedule](/docs/schedule) |
| Background jobs that start and finish | [Queue](/docs/queue) |

## Hosts

::support-matrix{rows="daemon"}
::

[Compare Daemon hosts](/docs/daemon/hosts).

## What you get

- [One file per Daemon](/docs/daemon/server-api#define-a-daemon): add a file in `server/daemons/`. The path is the name.
- [Automatic restarts](/docs/daemon/server-api#run-and-restart): failed runs retry after 1 second, doubling to 60 seconds. Five healthy minutes reset it.
- [Durable state](/docs/daemon/server-api#keep-state): `state.get()` and `state.set()` store one JSON value across restarts and Database transactions.
- [Ordered stops](/docs/daemon/server-api#stop-a-daemon): a stop aborts `signal` and runs `onStop()` callbacks in reverse order.
- [Failover leases](/docs/daemon/hosts#run-several-servers): a Default Database shares one lease so another server takes over after a crash.

## Limits

- State holds up to 64 KB (65536 bytes). Default `shutdownTimeout` is 25 seconds; set Docker `stop_grace_period` to 30 seconds.
- Heartbeats write every 10 seconds; 30 seconds without one stops the holder.
- Cloudflare stops Daemons on deploy without `onStop()`. Vercel runs production only (8 GB max; Hobby: 5 CPU hours, 420 GB-hours monthly). Netlify and Deno fail builds.

See [Server API](/docs/daemon/server-api) and [Hosts](/docs/daemon/hosts).

## Next

- [Run a stream reader](/docs/daemon/get-started)
- [Read the server API](/docs/daemon/server-api)

::agent-only
Use Daemon for work that must stay on and has no end, such as a stream reader or a socket client. Use Schedule for clock triggers and Queue for jobs that finish.

Install with `vitehub add daemon` (or `pnpm add @vite-hub/daemon`) and define files in `server/daemons/` using `defineDaemon()` from `vite-hub/daemon`. Import `listDaemons`, `getDaemon`, and `restartDaemon` from `vite-hub/daemon/runtime`.

Keep `run()` pending until `signal` aborts. Store a cursor in `state` and read it at the start, so a restart or a takeover continues where the last holder stopped. With a Default Database on Node or Vercel, pass `{ transaction: tx }` to `state.set()` to commit the cursor with your rows. Make the work idempotent, because a new holder can start before an old holder that lost its Lease finishes `onStop()`.

Set `instances: 0` or `disabled()` to keep a Daemon off on a deployment. On Vercel, add a remote Database and run `VITEHUB_HOST=vercel VITEHUB_HOST_SOURCE=cli pnpm exec vitehub prepare`, then commit `vercel.json`, `Dockerfile.vitehub`, and `Dockerfile.vitehub.dockerignore`.

Prove one start, one restart with `vitehub daemon restart <name>`, and a stop. Read `vitehub daemon get <name> --json` for `status`, `restarts`, `lastError`, and `state`.
::
