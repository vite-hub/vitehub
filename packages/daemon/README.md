# @vite-hub/daemon

[![npm version](https://img.shields.io/npm/v/@vite-hub/daemon)](https://npmx.dev/package/@vite-hub/daemon)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs/daemon)

`@vite-hub/daemon` runs long-running server work, such as a stream reader, on one server of a deployment at a time.

```sh
pnpm add vite-hub @vite-hub/daemon
```

A file in `server/daemons/` or a `*.daemon.ts` file turns Daemons on. The path is the name.

```ts
// server/daemons/reader.ts
import { defineDaemon } from "vite-hub/daemon";
import { setInterval } from "node:timers/promises";

export default defineDaemon<number>({
  async run({ signal, state }) {
    let count = (await state.get()) ?? 0;
    for await (const _ of setInterval(60_000, undefined, { signal })) {
      await state.set(++count);
    }
  },
});
```

## Contract

- `run()` starts once per deployment on one server. It must stay pending until `signal` aborts.
- When `run()` returns or throws before the stop, ViteHub records `lastError` and starts it again after a backoff of 1 s that doubles up to 60 s. A run of 5 minutes resets the backoff.
- A stop aborts `signal`, then runs the `onStop()` callbacks one at a time in reverse order. ViteHub waits at most `shutdownTimeout` (default `"25s"`) for them and for `run()`. A deploy, SIGTERM, a lost Lease, and `vitehub daemon restart` stop a Daemon.
- `state.get()` and `state.set(value)` hold one JSON value of at most 64 KB. It survives restarts and deploys. `state.set()` fails with `DAEMON_STATE_CLOSED` after the stop ends, so an old server cannot overwrite the state of the next one. `state.set(value, { transaction: tx })` writes in a transaction of the Default Database, so the state commits with the rows of `tx`; where state is not in that Database, it throws `DAEMON_STATE_TRANSACTION_UNSUPPORTED`.
- `memory` is a string literal such as `"1GB"`. The build reads it for hosts that size a Daemon process.
- `instances` is the literal `1` (default) or `0`. Other values fail with `DAEMON_DEFINITION_INVALID`. With `0`, no server runs the Daemon. Where you can query it, `vitehub daemon list` shows `stopped` and `vitehub daemon get <name>` shows the server role `off`. On Vercel, `vitehub prepare` writes the declared count to `vercel.json`, but CLI and dashboard scaling overrides take precedence across deployments. Run `vercel daemons scale <name> --reset` to clear them. On Cloudflare, a disabled Daemon skips startup and does not reschedule alarms. Netlify and Deno still fail the build for any Daemon.
- `disabled()` returns why the Daemon stays off on this deployment, such as a missing variable, or `undefined` to run it. ViteHub calls it once at start and logs the reason once. `vitehub daemon list` shows `off`, and `vitehub daemon get <name>` shows the reason in `disabled`. On Cloudflare, the Worker and an old alarm do not start the Daemon object. On Vercel, the server Function calls `disabled()` to answer inspection.

## Hosts

| Host | Runs Daemons |
| --- | --- |
| Node, Docker | A generated Nitro plugin in the server. With a Default Database, servers share the Lease `daemon:<name>` in `vitehub_leases` and the records in `vitehub_daemons`, so one server runs each Daemon and another takes over within about 30 s. Without a Database, records go to `.vitehub/data/daemons/`; run one server. `DAEMONS=false` keeps a server from running Daemons. |
| Cloudflare | One SQLite Durable Object `ViteHubDaemon` (binding `VITEHUB_DAEMON`, migration `vitehub-daemon-v1`) per Daemon. The first event of each Worker isolate calls `ensure()`, and a 30 s alarm starts `run()` again after a deploy or an eviction. The record and state are in Durable Object storage. A deploy or an eviction stops the Daemon without `onStop()`, so `gracefulStop` is `false`. |
| Vercel | Production deployments only. Each Daemon runs in its own Vercel Daemon container, started from the Vercel build with `VITEHUB_DAEMON=<name>`. Needs a Database. `vitehub prepare` writes the `daemons` of `vercel.json`, `Dockerfile.vitehub`, and its `.dockerignore`. A production build fails with `DAEMON_VERCEL_CONFIG_STALE` when they differ from the Daemons. Queue and Blob calls read `VERCEL_OIDC_TOKEN_FILE`. Hobby gives 5 Active CPU hours and 420 GB-hours a month. |
| Netlify, Deno | No. The build fails with `DAEMON_HOST_UNSUPPORTED`. |

`vite dev` runs Daemons on every host and restarts one when its file changes.

## Contributed Daemons

A ViteHub Vite plugin can add a Daemon from its `vitehub.daemons(context)` hook. It returns `{ name, definition: { module }, reason? }` entries, where `module` is an absolute file path with a default export Daemon. Contributed Daemons run, show, and restart like files in `server/daemons/`. A name that a file uses too fails with `DAEMON_DEFINITION_INVALID`. For example, `@vite-hub/agent` adds `discord-gateway/<channel>` for a `discord()` Channel with an `on.mention` handler.

## Inspect

```sh
vitehub daemon list
vitehub daemon get reader --json
vitehub daemon restart reader --url https://my-app.example.com
```

The commands run the `daemon.list`, `daemon.get`, and `daemon.restart` operations. `status` is `running`, `restarting`, or `stopped`. `server.role` tells what the server that answered does: `holder`, `standby`, or `off`. `vitehub inspect definitions` lists the Daemons.

## Subpaths

| Import | Use |
| --- | --- |
| `@vite-hub/daemon` | `defineDaemon()` and its types. |
| `@vite-hub/daemon/cloudflare` | The runtime for generated Cloudflare Workers and Daemon Durable Objects. |
| `@vite-hub/daemon/runtime` | `startDaemons()`, `startDaemonHost()`, `listDaemons()`, `getDaemon()`, `restartDaemon()`, and the file store. |
| `@vite-hub/daemon/database` | `createDatabaseDaemonStore()`, the store in the `vitehub_daemons` table. |
| `@vite-hub/daemon/operations` | `daemonOperations`. |
| `@vite-hub/daemon/vite` | `hubDaemon()`, the plugin that `vitehub()` adds. |
