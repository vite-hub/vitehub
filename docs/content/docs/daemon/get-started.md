---
title: Run a stream reader with Daemon
description: Write a Daemon that reads a stream and keeps a cursor, then restart it and see the cursor stay.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

A Daemon is server code that never ends. A stream reader is one example: it stays connected and handles each item that arrives. ViteHub runs it on one server and starts it again when it stops.

In this tutorial, you write a stream reader that counts items and keeps a cursor. Then you restart it from the CLI, and you see that it continues from the cursor.

> [!NOTE] Before you start
> Start with the app from [Installation](/docs/getting-started/installation). Everything runs locally on your computer, with no account or API key needed.

::tutorial-step{title="Install Daemon"}
## Install Daemon

Install the Daemon package:

```bash pm [commands/install]
pnpm add @vite-hub/daemon
```

You do not need to change your ViteHub options. The Daemon file that you create next turns Daemon on. Without a Database, ViteHub keeps the Daemon records in `.vitehub/data/daemons/`.

::

::tutorial-step{title="Write the Daemon"}
## Write the Daemon

:::copy-prompt
Add a Daemon to this app in `server/daemons/`, and install Daemon first if it is missing. Follow https://vitehub.dev/docs/daemon/get-started#write-the-daemon
:::

Create `server/daemons/stream-reader.ts`. The path is the name of the Daemon: `stream-reader`.

```ts [server/daemons/stream-reader.ts]
import { setInterval } from 'node:timers/promises'
import { defineDaemon } from 'vite-hub/daemon'

export default defineDaemon<{ cursor: number }>({
  async run({ name, signal, state, onStop }) {
    let cursor = (await state.get())?.cursor ?? 0
    console.log(`${name} starts at item ${cursor}`)
    onStop(() => console.log(`${name} stops at item ${cursor}`))

    // One item every 2 seconds. The loop ends when the signal aborts.
    for await (const _ of setInterval(2000, undefined, { signal })) {
      cursor += 1
      await state.set({ cursor })
    }
  },
})
```

- `state.get()` returns the value that `state.set()` stored last, or `undefined` the first time. The type of the value is the type that you pass to `defineDaemon<State>()`.
- `signal` aborts when ViteHub stops the Daemon. `setInterval` from `node:timers/promises` ends when the signal aborts, so `run()` returns.
- `onStop()` adds a callback that runs after the stop starts. Use it to flush or close what the Daemon opened.
- `run()` must stay pending until the signal aborts. If it returns or throws before, ViteHub records the error and starts it again.

In a real app, replace the interval with your stream client. Pass it the `signal`, and save the cursor after each batch.

::

::tutorial-step{title="Run it"}
## Run it

Start the dev server:

```bash [commands/dev]
pnpm dev
```

The dev server runs the Daemon and prints the log lines of your code:

```txt [output/dev-server.txt]
stream-reader starts at item 0
```

Open a second terminal in the same folder and list the Daemons:

```bash [commands/list]
pnpm vitehub daemon list
```

```txt [output/list.txt]
DAEMON         STATUS   HOLDER                       HEARTBEAT                 RESTARTS  LAST ERROR
stream-reader  running  web-1:48213:3f9c1a7e         2026-12-05T10:15:12.402Z  0         -
```

Read one Daemon with its state:

```bash [commands/get]
pnpm vitehub daemon get stream-reader
```

```txt [output/get.txt]
Daemon            stream-reader
Status            running
Holder            web-1:48213:3f9c1a7e
Started at        2026-12-05T10:15:02.118Z
Heartbeat at      2026-12-05T10:15:12.402Z
Restarts          0
Last error        -
Shutdown timeout  25s
This server       web-1:48213:3f9c1a7e (holder)
State: {"cursor":5}
```

The Daemon writes `heartbeatAt` every 10 seconds. If it writes none for 30 seconds, the status is `stopped`. Add `--json` to get the same data as JSON, in `output`.

::

::tutorial-step{title="Restart it"}
## Restart it

Restart the Daemon by hand:

```bash [commands/restart]
pnpm vitehub daemon restart stream-reader
```

```txt [output/restart.txt]
Restarted stream-reader.
```

The dev server terminal shows the stop and the new start. The new run reads the saved cursor and continues:

```txt [output/dev-server-restart.txt]
stream-reader stops at item 8
stream-reader starts at item 8
```

`restarts` is now `1` in `vitehub daemon get stream-reader`. The dev server also restarts a Daemon when you save its file.

To see a failure, add `throw new Error('lost the stream')` before the loop and save the file. `vitehub daemon get` shows `restarting` and the message in `Last error`. ViteHub tries again after 1 second, then 2, and so on up to 60 seconds. Remove the line to stop it.

::

## What happens when you deploy

Keep the Daemon file when you change hosts that support Daemons:

- **Node or Docker**: the server process runs the Daemon. A deploy or SIGTERM stops it. The next server starts it and reads the saved state. Docker waits 10 seconds by default before it kills a container, and a Daemon can use 25 seconds to stop. Set `stop_grace_period: 30s` in Compose, or run `docker stop -t 30`.
- **With several servers**: add a Default Database, so one server runs the Daemon and another takes over in about 30 seconds. Without a Database, run one server.
- **Cloudflare**: one Durable Object runs the Daemon, and an alarm starts it again after a deploy. A deploy stops it without `onStop()`, so write the cursor to `state` as the work goes.
- **Vercel**: a Vercel Daemon container runs each Daemon on production deployments. Add a Database, run `vitehub prepare`, and commit `vercel.json` and `Dockerfile.vitehub`. Preview deployments run no Daemon. The Hobby plan gives 5 Active CPU hours and 420 GB-hours a month.
- **Netlify or Deno**: the build fails with `DAEMON_HOST_UNSUPPORTED`, because these hosts have no process that stays on.

[Hosts](/docs/daemon/hosts) has the details for each host.

## Next steps

::card-group
:::card{title="Server API" icon="i-lucide-code-2" to="/docs/daemon/server-api"}
See every option, the stop rules, the state limits, and the CLI.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/daemon/hosts"}
Run Daemons on Node and Docker, and see what the other hosts do.
:::
::
