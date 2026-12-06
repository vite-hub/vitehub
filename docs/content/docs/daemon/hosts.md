---
title: Daemon hosts
description: See which hosts run Daemons, how servers share one Daemon, and how to set the Docker stop time.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

A Daemon needs a process that stays on. That is a Node server, with or without Docker, or a Durable Object on Cloudflare.

## Host support

| Host | Runs Daemons | Build |
| --- | --- | --- |
| `vite dev` | Yes, on every host. The dev server restarts a Daemon when its file changes. | Not a build. |
| Node, Docker | Yes. A generated Nitro plugin runs them in the server process. | Works. |
| Cloudflare | Yes. One Durable Object runs each Daemon. A deploy or an eviction stops it without `onStop()`. | Works. |
| Vercel | Not yet. | Fails with [`DAEMON_HOST_NOT_YET`](/docs/daemon/diagnostics/daemon_host_not_yet). |
| Netlify | No. It has no process that stays on. | Fails with [`DAEMON_HOST_UNSUPPORTED`](/docs/daemon/diagnostics/daemon_host_unsupported). |
| Deno | No. It has no ViteHub output that keeps a process on. | Fails with [`DAEMON_HOST_UNSUPPORTED`](/docs/daemon/diagnostics/daemon_host_unsupported). |

The build fails and names the files that define Daemons. Deploy to the `node` host until your host is supported, or remove the Daemon files.

## Node and Docker

The generated plugin starts each Daemon in the server process. It joins the server shutdown drain, so a deploy or SIGTERM stops each Daemon with its `shutdownTimeout`. The drain waits for the longest `shutdownTimeout` plus 5 seconds.

### Run one server

Without a Database, ViteHub keeps the Daemon records in `.vitehub/data/daemons/` and holds the Lease in memory. Run one server. In Docker, mount `.vitehub/data` as a volume so a new container keeps the state.

### Run several servers

With a Default Database of any driver, the servers of a deployment share the Daemons:

- Each Daemon has the Lease `daemon:<name>` in the `vitehub_leases` table. The server that holds the Lease runs the Daemon.
- The holder writes its record in the `vitehub_daemons` table: status, holder, heartbeat, restarts, last error, and state. ViteHub creates the table when it is missing.
- When the holder stops, or loses its Lease, another server takes over in about 30 seconds and reads the saved state.
- `vitehub daemon restart` on a server that does not hold the Daemon asks the holder. The holder restarts it at its next heartbeat, within 10 seconds.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    database: true,
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      database: true,
    }),
  ],
})
```
:::
::

See [Database configuration](/docs/database/configure) for the Default Database. If the Database fails when the server starts, ViteHub logs a warning and uses memory and files. Then run one server.

::warning
A new holder can start before an old holder that lost its Lease finishes `onStop()`. Make the work safe to run twice. Read the cursor from `state` at the start of `run()`.
::

### Turn Daemons off on one server

Set `DAEMONS=false` on a server that must not run Daemons, such as a server that only answers requests. It never takes a Lease. `vitehub daemon get` on that server shows `server.role` as `off`. `DAEMONS=0` does the same.

### Set the Docker stop time

A stop gives each Daemon up to its `shutdownTimeout`, 25 seconds by default. Docker waits 10 seconds by default before it kills the container. Raise the wait so `onStop()` can finish:

```yaml [compose.yaml]
services:
  app:
    build: .
    stop_grace_period: 30s
```

With `docker run` or `docker stop`, use `-t 30`:

```bash [Terminal]
docker stop -t 30 my-app
```

If you set a longer `shutdownTimeout`, add about 5 seconds for the drain and set the Docker time above it.

## Cloudflare

The Cloudflare build adds one SQLite Durable Object class, `ViteHubDaemon`, to the Worker. Each Daemon gets its own object, named after the Daemon. The build adds these entries to the generated `wrangler.json`:

```json [wrangler.json]
{
  "durable_objects": {
    "bindings": [{ "name": "VITEHUB_DAEMON", "class_name": "ViteHubDaemon" }]
  },
  "migrations": [{ "tag": "vitehub-daemon-v1", "new_sqlite_classes": ["ViteHubDaemon"] }]
}
```

The Daemon starts and stays on like this:

- The first request, cron, queue batch, or email of each Worker isolate calls `ensure()` on the object of each Daemon. The object starts `run()` when it does not run.
- The object sets an alarm every 30 seconds. When Cloudflare dropped the object, the alarm starts `run()` again in a new object.
- The record and `state` are in the Durable Object storage. A new object reads them.
- `vitehub daemon restart` aborts `signal`, runs the `onStop()` callbacks, and starts `run()` again in the same object.

::warning
A deploy or an eviction stops the object with no warning. `signal` does not abort and `onStop()` does not run. `vitehub daemon get` shows `gracefulStop: false` on Cloudflare. Write the cursor to `state` as the work goes, not only in `onStop()`. The alarm is scheduled for 30 seconds later, but can arrive late. The Daemon restarts when the next alarm or startup call reaches it.
::

An outbound WebSocket keeps the object in memory and the object does not hibernate. Cloudflare bills the object for the time that it stays on.

## Development

`vite dev` runs Daemons on every host, also on hosts that fail the build. In `vite dev`, a change in a Daemon file stops the old Daemon, runs its `onStop()` callbacks, and starts the new one.

Run `vitehub daemon list` in a second terminal to see them. The commands call the dev server. See [Server API](/docs/daemon/server-api#inspect-from-the-cli).

## Check a deployment

```bash [Terminal]
pnpm vitehub daemon list --url https://my-app.example.com
pnpm vitehub daemon get stream-reader --url https://my-app.example.com --json
```

With `--url`, the app needs the Console on. See [Run any operation](/docs/cli/inspect#run-any-operation). Look for `status` `running`, a recent `heartbeatAt`, and `restarts` that does not grow. A `status` of `stopped` with an old heartbeat means no server holds the Daemon. A `restarting` status with a `lastError` means `run()` fails and ViteHub waits before it tries again.
