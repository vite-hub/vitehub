---
title: Daemon
layout: landing
navigation.title: Overview
description: Run long-lived server work, such as a stream reader, on one server of a deployment, with state that survives restarts and deploys.
navigation.order: 1
icon: i-lucide-activity
---

::product-hero{headline="Run work that never ends on one server." tagline="Define `server/daemons` files. ViteHub runs each one on one server and starts it again when it fails." hosts="Node, Docker"}
  :::code-tree
  ```ts [server/daemons/stream-reader.ts]
  import { setInterval } from 'node:timers/promises'
  import { defineDaemon } from 'vite-hub/daemon'

  // The path is the name. One server of the deployment runs it.
  export default defineDaemon<{ cursor: number }>({
    async run({ name, signal, state, onStop }) {
      let cursor = (await state.get())?.cursor ?? 0
      onStop(() => console.log(`${name} stopped at ${cursor}`))
      // The signal aborts on a deploy, SIGTERM, or restart
      for await (const _ of setInterval(2000, undefined, { signal })) {
        cursor += 1
        await state.set({ cursor })
      }
    },
  })
  ```

  ```yaml [compose.yaml]
  services:
    app:
      build: .
      # Docker waits 10 s by default. A Daemon waits up to 25 s.
      stop_grace_period: 30s
  ```
  :::
::

## Pick it when

Pick Daemon for work that must stay on, such as a stream reader. Pick Schedule for clock triggers, or Queue for jobs.

::product-features
  :::product-feature-item{title="One file per Daemon" icon="i-lucide-file-code-2" to="/docs/daemon/server-api#define-a-daemon"}
  Add a file in `server/daemons`. The path is the name. One server of the deployment runs it.
  :::

  :::product-feature-item{title="Starts again after a failure" icon="i-lucide-refresh-cw" to="/docs/daemon/server-api#run-and-restart"}
  A failed `run()` starts again after 1 second, then 2, up to 60 seconds. Five healthy minutes reset the wait.
  :::

  :::product-feature-item{title="State that survives" icon="i-lucide-database" to="/docs/daemon/server-api#keep-state"}
  Keep one JSON value of up to 64 KB, such as a cursor. It survives restarts and deploys.
  :::

  :::product-feature-item{title="Stops with a signal" icon="i-lucide-circle-stop" to="/docs/daemon/server-api#stop-a-daemon"}
  A stop aborts `signal`, runs the `onStop()` callbacks, and waits up to 25 seconds.
  :::

  :::product-feature-item{title="Another server takes over" icon="i-lucide-server" to="/docs/daemon/hosts#node-and-docker"}
  With a Default Database, servers share one Lease for each Daemon. A new holder starts in about 30 seconds.
  :::

  :::product-feature-item{title="Node, Docker, Cloudflare, and Vercel" icon="i-lucide-cloud-cog" to="/docs/daemon/hosts#host-support"}
  On Cloudflare, one Durable Object runs each Daemon. Vercel runs each Daemon in its own Vercel Daemon container. Netlify and Deno cannot run a Daemon.
  :::
::

## Next

- [Run a stream reader](/docs/daemon/get-started)
- [Read the Daemon server API](/docs/daemon/server-api)
- See a Daemon in a full app in [Tidepool](https://github.com/vite-hub/tidepool), which reads the Bluesky firehose on Cloudflare, Vercel, and Docker.

::agent-only
Use Daemon for work that must stay on and has no end, such as a stream reader or a socket client. Use Schedule for clock triggers and Queue for jobs that finish.

Keep `run()` pending until `signal` aborts. Store a cursor in `state` and read it at the start, so a restart or a takeover continues where the last holder stopped. Make the work idempotent, because a new holder can start before an old holder that lost its Lease finishes `onStop()`.

Prove one start, one restart with `vitehub daemon restart <name>`, and a stop. Read `vitehub daemon get <name> --json` for `status`, `restarts`, `lastError`, and `state`.
::
