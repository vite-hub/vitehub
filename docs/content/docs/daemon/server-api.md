---
title: Daemon server API
description: Define a Daemon, keep state, stop it with a signal, and inspect it from code and the CLI.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `defineDaemon` from `vite-hub/daemon` | Declare a Daemon. The main entry also exports its types and `daemonErrors`. |
| `startDaemons`, `startDaemonHost`, `listDaemons`, `getDaemon`, `restartDaemon` from `vite-hub/daemon/runtime` | Start Daemons from custom server wiring, and read or restart them. The generated Nitro plugin calls `startDaemons()` for you. |
| `createFileDaemonStore` from `vite-hub/daemon/runtime` | The store in `.vitehub/data/daemons/`, for an app without a Database. |
| `createDatabaseDaemonStore` from `vite-hub/daemon/database` | The store in the `vitehub_daemons` table of the Default Database. |
| `daemonOperations` from `vite-hub/daemon/operations` | The `daemon.*` operations of the CLI, the Console, and MCP. |
| `hubDaemon` from `@vite-hub/daemon/vite` | The plugin that `vitehub()` adds, for library authors. It finds the Daemon files and writes the Nitro plugin. |

## Define a Daemon

A file in `server/daemons/` or a `*.daemon.ts` file turns Daemon on. The path is the name, so `server/daemons/feeds/reader.ts` is `feeds/reader`. You can also set `daemon: true` in `vitehub()` for the same defaults.

```ts [server/daemons/stream-reader.ts] fragment
import { defineDaemon } from 'vite-hub/daemon'

export default defineDaemon<{ cursor: number }>({
  shutdownTimeout: '25s',
  memory: '1GB',
  instances: 1,
  async run({ name, signal, state, onStop }) {
    const saved = await state.get()
    const reader = openStream({ cursor: saved?.cursor, signal })
    reader.on('batch', batch => state.set({ cursor: batch.cursor }))
    onStop(() => reader.flush())
    await reader.closed
  },
})
```

| Option | Does |
| --- | --- |
| `run(context)` | The work. It starts once per deployment, on one server. It must stay pending until `signal` aborts. |
| `shutdownTimeout` | How long ViteHub waits for `run()` and the `onStop()` callbacks after a stop. A duration such as `'25s'`. Default: `'25s'`. |
| `memory` | A string literal such as `'1GB'` or `'512MB'`. The build reads it for hosts that size the process of a Daemon. |
| `instances` | `1` or `0`, as a literal. Default: `1`. With `0`, no server runs the Daemon. See [Turn a Daemon off](#turn-a-daemon-off). |
| `disabled()` | Returns why the Daemon stays off on this deployment, such as a missing variable, or `undefined` to run it. See [Turn a Daemon off without a value](#turn-a-daemon-off-without-a-value). |

`run()` gets one context object:

| Field | Is |
| --- | --- |
| `name` | The name of the Daemon, from its path. |
| `signal` | An `AbortSignal` that aborts when ViteHub stops the Daemon. |
| `state` | `get()` and `set(value)` for one JSON value. See [Keep state](#keep-state). |
| `onStop(callback)` | Adds a callback that runs when the Daemon stops. See [Stop a Daemon](#stop-a-daemon). |

`memory` and `instances` must be literals, because the build reads the file and does not run it. A `memory` that is not a size, an `instances` that is not `0` or `1`, or a `run` or `disabled` that is not a function, fails with `DAEMON_DEFINITION_INVALID`.

For Vercel, default-export `defineDaemon()` with an inline options object. If a spread or computed key could set `instances`, put an explicit `instances: 0` or `instances: 1` after it so the build can determine the count.

### Turn a Daemon off

A Daemon runs on one server at a time, so `instances` is `1` or `0`. Set `instances: 0` to keep the Daemon in the app without starting it. In a deployment where you can query the Daemon, the `vitehub daemon list` table shows `stopped` and `vitehub daemon get <name>` shows the server role `off`. Set `instances` back to `1` and redeploy to run the Daemon again.

- On Node and Docker, the server does not start the Daemon.
- On Vercel, run `vitehub prepare` before you deploy the new count. CLI and dashboard scaling overrides take precedence across deployments. If an override is set, run `vercel daemons scale <name> --reset` to use the deployed count. See [Quota and cost](/docs/daemon/hosts#quota-and-cost).
- On Cloudflare, the Worker skips startup for a disabled Daemon. If an alarm from an earlier deployment fires, it does not start the Daemon or schedule another alarm.
- On Netlify and Deno, the build fails for every Daemon, including one with `instances: 0`.

### Turn a Daemon off without a value

Use `disabled()` when the Daemon cannot work without a value that the deployment may not set, such as a token. ViteHub calls it once when the server starts. When it returns a string, ViteHub does not run the Daemon and logs one line, for example `[vitehub:daemon] reader is off. Set READER_TOKEN to turn it on.` `vitehub daemon list` shows `off`, and `vitehub daemon get <name>` shows the reason in `disabled` and the server role `off`. Set the value and restart the server to run the Daemon.

```ts [server/daemons/reader.ts] fragment
import { defineDaemon } from 'vite-hub/daemon'

export default defineDaemon({
  disabled: () => process.env.READER_TOKEN ? undefined : 'Set READER_TOKEN to turn it on.',
  async run({ signal }) {
    await startReader(process.env.READER_TOKEN, signal)
  },
})
```

On Cloudflare, the Worker calls `disabled()` at its first event and does not start the Daemon object. An alarm from an earlier deployment does not wake the object again. On Vercel, the server Function calls `disabled()` when it answers `vitehub daemon list` or `vitehub daemon get`, so give the Function and the Daemon container the same variables.

Other ViteHub packages can add Daemons too. A `discord()` Channel with an `on.mention` handler adds `discord-gateway/<channel>`, which keeps the Discord Gateway open. See [Keep the Discord Gateway open](/docs/channels/server-api#keep-the-discord-gateway-open). Added Daemons run, show, and restart like your files. A file with the same name fails with `DAEMON_DEFINITION_INVALID`.

## Run and restart

One server of a deployment runs `run()`. When it returns or throws before a stop, ViteHub records `lastError` and starts it again after a wait:

- The first wait is 1 second. Each failure doubles it, up to 60 seconds.
- A run that lasts 5 minutes before it fails resets the wait to 1 second.
- A `run()` that returns before the stop counts as a failure. The error is `DAEMON_RUN_ENDED`.

`restarts` counts each start after the first one. It also counts the first start after a deploy or a takeover.

## Keep state

`state` holds one JSON value for the Daemon. It survives restarts and deploys.

| Function | Does |
| --- | --- |
| `state.get()` | Returns the value that `set()` stored last, or `undefined` before the first `set()`. |
| `state.set(value)` | Stores `value` and resolves when it is stored. |
| `state.set(value, { transaction: tx })` | Stores `value` in `tx`, a transaction of the Default Database. See [Commit state with your rows](#commit-state-with-your-rows). |

Keep a cursor or a small summary in `state`. Keep large data in the Database, KV, or Blob. `state.set()` throws:

| Error | When |
| --- | --- |
| [`DAEMON_STATE_TOO_LARGE`](/docs/daemon/diagnostics/daemon_state_too_large) | The JSON text is more than 64 KB (65536 bytes). |
| [`DAEMON_STATE_INVALID`](/docs/daemon/diagnostics/daemon_state_invalid) | The value is not JSON, such as a function, `undefined`, a BigInt, or a cycle. |
| [`DAEMON_STATE_CLOSED`](/docs/daemon/diagnostics/daemon_state_closed) | The stop has ended or the server lost its Lease. An old server cannot overwrite the state of the next one. |
| [`DAEMON_STORE_FAILED`](/docs/daemon/diagnostics/daemon_store_failed) | ViteHub could not write the record. Read `cause`. |
| [`DAEMON_STATE_TRANSACTION_UNSUPPORTED`](/docs/daemon/diagnostics/daemon_state_transaction_unsupported) | You passed `transaction`, and the state is not in the Default Database. |

### Commit state with your rows

A Daemon that writes rows and then moves its cursor can lose one of the two in a crash. Pass the `tx` of `db.transaction()` to `state.set()`, and the cursor commits or rolls back with the rows:

```ts [server/daemons/reader.ts] fragment
import { defineDaemon } from 'vite-hub/daemon'
import { useDatabase } from 'vite-hub/database'

export default defineDaemon<{ cursor: number }>({
  async run({ signal, state }) {
    const { db, schema } = useDatabase()
    for await (const batch of readStream({ cursor: (await state.get())?.cursor, signal })) {
      await db.transaction(async (tx) => {
        await tx.insert(schema.events).values(batch.events)
        await state.set({ cursor: batch.cursor }, { transaction: tx })
      })
    }
  },
})
```

- It works when Daemon state lives in the Default Database: Postgres or libSQL, on the node and vercel hosts. On Cloudflare the state is in a Durable Object, and without a Default Database it is in `.vitehub/data/daemons/`. There `state.set()` throws `DAEMON_STATE_TRANSACTION_UNSUPPORTED`.
- `tx` must be an open transaction of the Default Database. Another value throws `DATABASE_AFTER_COMMIT_NO_TRANSACTION`, an ended one `DATABASE_TRANSACTION_ENDED`, and one of another Database `DATABASE_AFTER_COMMIT_WRONG_DATABASE`.
- The write checks the Lease of the Daemon in `tx`. When this server lost the Lease, `state.set()` throws `DAEMON_STATE_CLOSED`, and the transaction rolls back unless you catch it. On Postgres, the Lease row stays locked until the commit, so keep the transaction short.

## Stop a Daemon

A deploy, SIGTERM, a lost Lease, `vitehub daemon restart`, and a change of the Daemon file in `vite dev` stop a Daemon. A stop works in this order:

1. ViteHub aborts `signal`.
2. ViteHub runs the `onStop()` callbacks one at a time, in reverse order. The last callback that you add runs first. A callback that throws is logged, and the next one still runs.
3. ViteHub waits for the callbacks and for `run()`, at most `shutdownTimeout`.
4. After that, `state.set()` throws `DAEMON_STATE_CLOSED`.

If the work does not end within `shutdownTimeout`, ViteHub logs a warning and goes on. Make the work in `onStop()` shorter than `shutdownTimeout`, or set a longer one.

A new holder can start before an old holder that lost its Lease finishes `onStop()`. Make the work safe to run twice, and read the cursor from `state`.

On Node, a stop joins the server shutdown drain. The drain waits for the longest `shutdownTimeout` of your Daemons plus 5 seconds. In Docker, the default stop grace period is 10 seconds, so set `stop_grace_period: 30s` in Compose, or run `docker stop -t 30`, for the default of 25 seconds.

## Inspect from the CLI

```bash [Terminal]
pnpm vitehub daemon list
pnpm vitehub daemon get stream-reader --json
pnpm vitehub daemon restart stream-reader --url https://my-app.example.com
```

Without `--url`, a command calls the dev server of this project. With `--url`, it calls a deployed app with the Console on. See [Run any operation](/docs/cli/inspect#run-any-operation).

| Command | Operation | Does |
| --- | --- | --- |
| `vitehub daemon list` | `daemon.list` | Lists the Daemons with status, holder, last heartbeat, restarts, and last error. |
| `vitehub daemon get <name>` | `daemon.get` | Shows one Daemon with its state. `--json` prints the record in `output`. |
| `vitehub daemon restart <name>` | `daemon.restart` | Stops the Daemon and starts it again. |

`get` returns these fields:

| Field | Is |
| --- | --- |
| `name` | The name of the Daemon. |
| `status` | `running`, `restarting`, or `stopped`. It is also `stopped` when the holder wrote no heartbeat for 3 heartbeat periods (30 seconds). |
| `holder` | The id of the server that holds the Daemon. |
| `startedAt` | When the current run started, as an ISO 8601 time. |
| `heartbeatAt` | The last heartbeat. The holder writes it every 10 seconds. |
| `restarts` | How many times the Daemon started again. |
| `lastError` | `{ message, at }` of the last failure of `run()`. |
| `state` | The stored state. |
| `gracefulStop` | `true` when a stop runs `onStop()` and waits for `shutdownTimeout`. `true` on Node. `false` on Cloudflare, where a deploy or an eviction stops the Daemon without `onStop()`. |
| `shutdownTimeout` | The `shutdownTimeout` of the Daemon. |
| `memory` | The `memory` of the Daemon, when you set it. |
| `server` | `{ id, role }` of the server that answered. `role` is `holder`, `standby`, or `off`. |

`server.role` is `holder` when this server runs the Daemon, `standby` when it waits to take over, and `off` when `DAEMONS=false` is set on it. When another server holds the Daemon, `restart` asks the holder to restart it at its next heartbeat, within 10 seconds, and prints that.

`vitehub inspect definitions` lists the Daemons of the app. See [Inspect](/docs/cli/inspect).

## Read Daemons from code

Trusted server code can read and restart Daemons with the functions of `vite-hub/daemon/runtime`.

```ts [server/api/daemons/[name].get.ts]
import { defineEventHandler, getRouterParam } from 'vite-hub/server'
import { getDaemon } from 'vite-hub/daemon/runtime'

export default defineEventHandler(async (event) => {
  const daemon = await getDaemon(getRouterParam(event, 'name') ?? '')
  return { status: daemon.status, state: daemon.state }
})
```

| Function | Returns |
| --- | --- |
| `listDaemons()` | The Daemons of this server, each without `state`. |
| `getDaemon(name)` | One Daemon with its state. An unknown name throws `DAEMON_NOT_FOUND`. |
| `restartDaemon(name)` | `{ name, restart: 'now' \| 'requested' }`. `now` when this server holds the Daemon, else `requested`. |

Protect a route like this one before you deploy it. It shows the state of your Daemon.
