---
title: Daemon hosts
description: See which hosts run Daemons, how servers share one Daemon, how to set the Docker stop time, and how Vercel runs Daemons.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

A Daemon requires a long-lived process: a Node server (with or without Docker), a Cloudflare Durable Object, or a Vercel Daemon.

## Host support

| Host | Runs Daemons | Build |
| --- | --- | --- |
| `vite dev` | Yes, on every host. The dev server restarts a Daemon when its file changes. | Not a build. |
| Node, Docker | Yes. A generated Nitro plugin runs them in the server process. | Works. |
| Cloudflare | Yes. One Durable Object runs each Daemon. A deploy or an eviction stops it without `onStop()`. | Works. |
| Vercel | Yes, on production deployments. Each Daemon runs in its own Vercel Daemon container. | Needs a Database and the files of `vitehub prepare`. |
| Netlify | No. It has no process that stays on. | Fails with [`DAEMON_HOST_UNSUPPORTED`](/docs/daemon/diagnostics/daemon_host_unsupported). |
| Deno | No. It has no ViteHub output that keeps a process on. | Fails with [`DAEMON_HOST_UNSUPPORTED`](/docs/daemon/diagnostics/daemon_host_unsupported). |

On Netlify and Deno, the build fails and names the files that define Daemons. Deploy to the `node`, `cloudflare`, or `vercel` host, or remove the Daemon files.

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

Enable a Default Database (`database: true` in `vitehub()` or `nuxt.config.ts`; see [Database configuration](/docs/database/configure)). If the Database fails when the server starts, ViteHub logs a warning, falls back to memory and files, and requires running one server. Make `run()` safe to run twice and read the cursor from `state`, because a new holder can start before an old holder finishes `onStop()` (see [Stop a Daemon](/docs/daemon/server-api#stop-a-daemon)).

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

With `docker run` or `docker stop`, pass `-t 30` (`docker stop -t 30 my-app`). If you set a longer `shutdownTimeout`, add about 5 seconds for the drain and set the Docker time above it.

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

With `instances: 0`, the Worker skips `ensure()` for that Daemon. An alarm left by an earlier deployment does not start `run()` or schedule another alarm.

::warning
Deploys and evictions stop the Durable Object without warning: `signal` never aborts and `onStop()` never runs (`gracefulStop: false` in `vitehub daemon get`). Persist your cursor to `state` continuously, not only in `onStop()`. Alarms schedule every 30 seconds but can fire late; the Daemon restarts on the next alarm or startup call.
::

An outbound WebSocket keeps the object in memory and the object does not hibernate. Cloudflare bills the object for the time that it stays on.

## Vercel

Vercel runs a Daemon in a container that stays on, next to the Functions of the deployment. ViteHub builds the same app for the `vercel` host and starts it in the container with `VITEHUB_DAEMON=<name>`. Only that Daemon runs in the container. The Functions run no Daemon.

### Set up

1. Add a Database. The container and the Functions share the Daemon records and Leases only through it. Without a Database, the build fails with [`DAEMON_VERCEL_DATABASE_REQUIRED`](/docs/daemon/diagnostics/daemon_vercel_database_required). Use a Database that every container reaches: a [Postgres Database](/docs/database/postgres#define-a-postgres-database) with `dialect: 'postgresql'` and `connection: { url: process.env.DATABASE_URL }`, or a remote libSQL in `TURSO_DATABASE_URL`. The default Database is SQLite and skips a Postgres `DATABASE_URL`. A local SQLite file is not shared.
2. Run `VITEHUB_HOST=vercel VITEHUB_HOST_SOURCE=cli pnpm exec vitehub prepare`. For Yarn, Bun, or npm, replace `pnpm exec` with `yarn`, `bunx`, or `npx`. This selects Vercel even if `vitehub()` sets a different `host`. The command writes these files in the project root:
   - `vercel.json`: one entry in `daemons` for each Daemon. ViteHub keeps the other keys and the `daemons` entries that it did not write.
   - `Dockerfile.vitehub`: a stage that builds the app, a stage that runs it with `ca-certificates`, and one stage for each Daemon.
   - `Dockerfile.vitehub.dockerignore`.
3. Commit the three files and deploy to production.

The image runs the Vercel bundle on Node.js 24. Set `engines.node` to `24.x` in `package.json`. This field takes precedence over the Vercel project setting, and a range such as `>=24.15` can still select Node.js 26. If `engines.node` is not set, select Node.js 24.x in the Vercel project settings. Remove `bunVersion` from `vercel.json`. The build fails early with [`DAEMON_VERCEL_RUNTIME_UNSUPPORTED`](/docs/daemon/diagnostics/daemon_vercel_runtime_unsupported) if the bundle targets Node.js 26 or Bun.

ViteHub declares Docker build arguments for environment-backed `env.public` and `env.define` values that are not marked secret. Set those values in Vercel's project environment. The Dockerfile records only the names, in the build stage, and does not forward server secrets as build arguments.

Re-run the prepare command whenever you add, remove, or rename a Daemon, or change `memory`, `shutdownTimeout`, or `instances`. After deleting the last Daemon, set `daemon: true` in `vitehub()` and re-run prepare (or remove the entries manually). Production builds check the committed files against your Daemons and fail with [`DAEMON_VERCEL_CONFIG_STALE`](/docs/daemon/diagnostics/daemon_vercel_config_stale) if they drift, because Vercel reads `vercel.json` and builds the image before the app build runs. Run `vitehub inspect output` to inspect `vercel.json` and `Dockerfile.vitehub`.

Each entry in `daemons` looks like this:

```json [vercel.json]
{
  "daemons": {
    "feeds-poller": {
      "root": "./",
      "entrypoint": "Dockerfile.vitehub#feeds-poller",
      "instances": { "iad1": 1 },
      "resources": { "requests": { "memory": "1Gi" } },
      "terminationGracePeriodSeconds": 30
    }
  }
}
```

- The name comes from the Daemon name. `feeds/poller` becomes `feeds-poller`.
- `instances` is the `instances` of the Daemon, `1` by default, in the first region of `regions` in `vercel.json`, or in `iad1`. `instances: 0` writes `0`.
- `memory` is the smallest Vercel size, `1Gi`, `2Gi`, `4Gi`, or `8Gi`, that holds the `memory` of the Daemon. The default is `1Gi`. More than 8 GB fails the build.
- `terminationGracePeriodSeconds` is the `shutdownTimeout` plus 5 seconds. On a deploy or a stop, Vercel sends SIGTERM. The Daemon gets its `shutdownTimeout` for `onStop()`, and then the container exits.

### Production only

Vercel runs Daemons only on production deployments. A preview build does not check the files and logs a warning that it runs no Daemon.

### Quota and cost

On the Hobby plan, the Daemons of a team get 5 Active CPU hours and 420 GB-hours of memory each month. A Daemon of 1 GiB that runs all the time uses the 420 GB-hours in about 17 days. To stop a Daemon and keep its entry, set `instances: 0` in `defineDaemon()` and run `vitehub prepare`, which writes `"instances": { "iad1": 0 }` to `vercel.json`.

Scaling from the Vercel CLI or dashboard does not change `vercel.json`. It sets an override that takes precedence in the regions it changes and stays in effect across deployments. An override of `1` can keep a container allocated even after you deploy `instances: 0`, though ViteHub does not call `run()` in that container. Run `vercel daemons scale feeds-poller --reset` to clear overrides and restore the deployed count.

### Queue, Blob, and the token file

A Daemon has no request, so it has no OIDC token header. Vercel writes the token of the container to the file in `VERCEL_OIDC_TOKEN_FILE`. Queue and Blob calls in a Daemon read the token from that file for each call, so a new token works without a restart.

### Build on Vercel

Vercel builds the image with `Dockerfile.vitehub`. The build stage runs the install and the `build` script of your package manager with `VITEHUB_HOST=vercel`. If the build of a Nitro app fails in the image because `rolldown` is missing, add `rolldown` to `devDependencies`.

## Check a deployment

In `vite dev`, Daemons run on every host and restart (calling `onStop()`) on file edits. Inspect local or deployed apps with `vitehub daemon list` and `vitehub daemon get <name>` (pass `--url <app-url>` when the Console is on; see [Inspect from the CLI](/docs/daemon/server-api#inspect-from-the-cli)). Look for `status` `running`, a recent `heartbeatAt`, and stable `restarts`: `stopped` with an old heartbeat means no server holds the Daemon, and `restarting` with `lastError` means `run()` is failing with backoff.
