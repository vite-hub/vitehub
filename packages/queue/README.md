# @vite-hub/queue

[![npm version](https://img.shields.io/npm/v/@vite-hub/queue)](https://npmx.dev/package/@vite-hub/queue)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/queue)](https://npmx.dev/package/@vite-hub/queue)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/queue` discovers background job handlers during a Vite build and connects `useQueue(name).send()` to Cloudflare Queues, Netlify Async Workloads, Vercel Queues, or a Node server that runs the jobs from Postgres or from local files. In `vite dev`, every app runs its jobs in the dev server, so you can test a handler without an account. A successful enqueue means the provider accepted the job. It does not mean the handler finished.

Apps turn on Queue in `vitehub()` and import from `vite-hub/queue`. The [Queue guide](https://vitehub.dev/docs/queue) covers that setup.

Times on a job are `Date` values: `job.enqueuedAt` in a handler, and `enqueuedAt`, `availableAt`, `expiresAt` and `failedAt` of a stored job. Over JSON they are ISO strings.

## Install

```sh
pnpm add vite-hub @vite-hub/queue
pnpm add -D vite
```

The package requires Node.js 24.15 or newer. Vite is an optional peer dependency and is required for definition discovery and provider output. The `vitehub` CLI, which `vite-hub` installs, provides the `vitehub provision` command used by the host guides.

For Vercel Queues, also install the provider package and the ambient types used by generated functions:

```sh
pnpm add @vercel/queue @vercel/functions
pnpm add -D @types/node @types/ws
```

For Netlify, install the Async Workloads client, and turn on the Async Workloads extension for the site in the Netlify UI:

```sh
pnpm add @netlify/async-workloads
```

## Build the first Queue Definition

The local provider runs Queue Definitions in a Node server without credentials. See [Run jobs on a Node server](#run-jobs-on-a-node-server). The example below selects Cloudflare explicitly, so its first result is a build that discovers a Queue Definition and emits provider configuration.

Define the handler in a discoverable file:

```ts
// src/welcome-email.queue.ts
import { defineQueue } from "@vite-hub/queue";

export default defineQueue<{ email: string }>({
  run: async ({ payload }) => {
    console.log(`Send welcome email to ${payload.email}`);
  },
});
```

Add `schema`, a Standard Schema such as a Valibot or Zod schema, to check each payload before it is sent. A payload that fails returns `QUEUE_PAYLOAD_INVALID`, and `run` gets the schema output type.

Enqueue it by its discovered name:

```ts
// server/api/welcome.post.ts
import { useQueue } from "vite-hub/queue";
import { defineEventHandler, readBody } from "vite-hub/server";

export default defineEventHandler(async (event) => {
  const body = await readBody<{ email?: string }>(event);
  if (!body?.email) return new Response("Missing email", { status: 400 });
  const [error, result] = await useQueue("welcome-email").send({ email: body.email });
  if (error) throw error;
  return result;
});
```

Turn Queue on in `vitehub()`. Nitro is the only host output:

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ host: "cloudflare", queue: { driver: "cloudflare" } })],
});
```

Run a production-shaped build:

```sh
pnpm vite build
```

A successful build writes `.vitehub/queue/registry.mjs` with the `welcome-email` definition. Nitro writes the Worker and `.output/server/wrangler.json`. The Wrangler configuration contains one generated producer binding and one consumer for the Queue Definition.

That build proves discovery and generated output only. In the built Worker, `useQueue(name).send()` needs a deployed Cloudflare binding and an existing queue before it can return `[undefined, { status: "queued" }]`. In `vite dev`, it needs neither: see [Run jobs in vite dev](#run-jobs-in-vite-dev). Use the [Cloudflare host guide](https://vitehub.dev/docs/frameworks-hosts/cloudflare) for provisioning and deployment checks. Do not import `.vitehub` or `dist` files from application code.

## Choose a driver

| Provider   | Choose it when                                                                                        | Generated output                                                    | Enqueue options                                                |
| ---------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| Cloudflare | The deployed runtime supplies request-scoped Cloudflare Queue bindings                                | Worker bundle and `wrangler.json` producer and consumer entries     | `contentType`, `delay`                                         |
| Netlify    | The site has the Async Workloads extension on                                                         | One Async Workloads function per Queue Definition and one Nitro route | `delay`                                                        |
| Vercel     | The deployment runs Vercel Queue callbacks and has a Queue region when the installed SDK requires one | One Nitro route per Queue Definition, with a Vercel queue trigger | `delay`, `idempotencyKey`, `region`, `retention`               |
| Local      | One Node server runs the jobs: `node .output/server/index.mjs`, Docker, or a WebContainer               | A Nitro plugin that runs stored jobs in the server process         | `delay`, `idempotencyKey`                                      |
| Postgres   | One or more Node servers share a Postgres database                                                    | A Nitro plugin that starts workers in each server process           | `delay`, `idempotencyKey`, `transaction`                       |

The ViteHub framework host selects Cloudflare for `host: "cloudflare"`, Netlify for `host: "netlify"`, and Vercel for `host: "vercel"`. For `host: "node"` and a Nitro `node-server` preset, it selects the postgres driver when the app has a Postgres Default Database, else the local driver. `vitehub({ queue: { driver: "postgres" } })` or `{ driver: "local" }` picks one on Node. The `cloudflare`, `netlify`, and `vercel` drivers work only on their own host, because their Queues deliver jobs only to that platform. ViteHub provides no Queue driver for Deno, so `vitehub({ queue })` fails there, also with `driver`. Set `queue: false` on Deno. Netlify keeps each job, and its scheduler can start a delayed job or a retry 1 to 2 minutes late; see [Run on Netlify](https://vitehub.dev/docs/queue/hosts#run-on-netlify). Check the [runtime and host support matrix](https://vitehub.dev/docs/frameworks-hosts/support-matrix) before choosing a deployment target.

Cloudflare needs a concrete request-scoped binding at runtime. Its generated queue resources can be created through the ViteHub Cloudflare provision step when the required account credentials are present. Cloudflare accepts `idempotencyKey` when the app has a Default Database (D1 or Postgres), and holds a key for 24 hours. Without a Database it returns `QUEUE_IDEMPOTENCY_NEEDS_DATABASE`. Cloudflare rejects Vercel-only options such as `region` and `retention`.

Vercel needs a generated topic and the `@vercel/queue` runtime. It rejects Cloudflare's `contentType` option. The [Vercel host guide](https://vitehub.dev/docs/frameworks-hosts/vercel) explains the generated Build Output boundary.

## Run jobs on a Node server

The local provider stores each accepted job as a file in `.vitehub/data/queue`, next to the KV `fs-lite` store, and runs the Queue Definition in the same server process. `useQueue(name).send()` returns after the file is written.

```ts
// vite.config.ts
import { vitehub } from "vite-hub"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vitehub({ host: "node", queue: true })],
})
```

`vitehub({ queue: { driver: "local", base: "data/queue" } })` selects it explicitly and changes the directory.

When a production server reopens a dev store, it redacts stored errors without a code before it exposes the jobs. Queue errors and `ViteHubError` keep their code and message.

- A failed job runs again after the `retries` delay of its Queue Definition: 10, 20, then 40 seconds by default. After `retries.limit` retries (3 by default), or after a Queue error that a retry cannot fix, it becomes a dead job. A dead job stays in its file with the last error. The provider keeps the 100 newest dead jobs of each Queue Definition.
- The server writes the attempt count before the handler runs. A job whose handler was running when the process stopped runs again after the restart. If that was the last attempt, the job becomes a dead job instead.
- Delivery is at least once. A successful handler can run again after a restart if the process stops before completion is saved, or if both deleting the job and saving its completed state fail. Make handler side effects idempotent.
- `delay` survives a restart. `idempotencyKey` returns the message ID of a pending or running job with the same key. A dead job does not hold its key. With `dedupeFor: '24h'`, the key also holds after the job has run, until the window ends. `sendBatch()` stores all jobs or none.
- The jobs survive a restart on the same disk. Another host, a new container, or an ephemeral filesystem does not have them. Run one server process per directory: there is no lock between processes, so two processes can run the same job.
- `onError` and `callbackOptions` are Cloudflare and Vercel options. The local provider does not call them.

The server logs the directory and this durability once when it starts. `vitehub queue list` shows the provider, the directory, `durability: "single-host"`, the dead-job limit, and the pending, running, and dead jobs of each Queue Definition. In `vite dev`, it also shows `rules`, the provider of the build. `vitehub queue jobs list` shows each job.

## Run jobs on several Node servers

The postgres driver keeps the jobs in the `vitehub_queue_jobs` table, and every server process of the app takes due jobs from it. The jobs use the client of the Default Database, postgres.js or the `pg` Pool of `driver: "node-postgres"`, so they connect as the Database does, whatever variable or URL its Definition reads. The app needs no other Postgres package. `QUEUE_POSTGRES_URL` on the server overrides it, and the jobs then open a postgres.js client, so install `postgres` for it. On node-postgres, the workers keep one more connection for `LISTEN`. When it drops, they check for jobs every second until the server restarts. An explicit `driver: "postgres"` without a Postgres Default Database needs `QUEUE_POSTGRES_URL`.

```ts
// vite.config.ts
import { vitehub } from "vite-hub"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [vitehub({ host: "node", queue: { driver: "postgres" } })],
})
```

- The first server creates the table and its indexes under `pg_advisory_xact_lock`, so servers that start at the same time do not race.
- Workers claim jobs with `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)`. A send wakes the workers with `NOTIFY`. Without it, each worker checks every second.
- A claim holds a job for 30 seconds, and a running handler renews it. When a process stops during a handler, another instance runs the job again with the next attempt number after the claim ends.
- Set `QUEUE_WORKERS=false` on a server process that must send jobs but not run them, such as a web server. The same build then runs as a web server or as a worker. Workers run by default. The startup log and `vitehub queue list` show `workers: false`. Another value than `true` or `false` stops the server with `QUEUE_WORKERS_INVALID`.
- Retries, dead jobs, `delay`, `idempotencyKey`, `sendBatch()`, and `concurrency` follow the local rules above, but dead jobs have no limit: they stay in the table until you retry or clear them. `concurrency` applies per process.
- Await `useQueue(name).send(payload, { transaction: tx })` inside a ViteHub Postgres Database transaction on postgres.js or node-postgres. The job goes into the jobs table in the transaction, so it rolls back with your changes and runs only after a commit. An ended transaction or one that reaches a different jobs table returns `QUEUE_TRANSACTION_DATABASE_MISMATCH` and saves nothing. Other drivers send through the outbox: see [Send after a Database commit](#send-after-a-database-commit).
- When Nitro closes, the workers stop taking jobs and wait up to 10 seconds for the running jobs.
- `vitehub queue list` shows the table and its database without the password, and `durability: "shared"`. `vitehub queue jobs` and the Console read the table, so any instance shows the jobs of all instances.
- `vite dev` runs the jobs of a postgres app with the local provider and the same rules, so development needs no Postgres.

## Send after a Database commit

`useQueue(name).send(payload, { transaction: tx })` sends the job only when the transaction of `tx` commits, on every driver. `tx` is the callback argument of `db.transaction()` on the Default Database: Postgres, PGlite, libSQL, or SQLite.

```ts fragment
await db.transaction(async (tx) => {
  await tx.insert(orders).values(order)
  const [error] = await useQueue("send-receipt").send({ orderId: order.id }, { transaction: tx })
  if (error) throw error
})
```

- The postgres driver saves the job in its jobs table in the transaction.
- The other drivers, and `vite dev`, save the job in the outbox, the table `vitehub_outbox` of the Default Database, in the transaction. After the commit, `await db.transaction()` sends it to the driver, then resolves. The result has `outboxId`. A rollback saves and sends nothing.
- A job is sent at least once. A failed send, or a process that stops after the commit, leaves the job `pending`, and the sweep sends it later: 30 seconds after the failure, then twice as long each time, at most one hour. After 10 failed sends the job is `failed` until `useQueueOutbox().retry(id)`.
- The outbox passes the `idempotencyKey` of the send to the driver, or the outbox ID when the send sets `dedupeFor` or omits `idempotencyKey`. A retry uses the same key, but a replacement after `dedupeFor` uses a new one. Cloudflare, Vercel, Postgres, and local can drop a second copy; Netlify has no idempotency key. A second send with the same key and queue returns the first `outboxId` and the status `"duplicate"` while the key is taken. A send with `transaction` takes `dedupeFor` as a send without one does, with the same checks. The outbox holds the key for that window instead of 7 days, and `stage()` rejects `dedupeFor`.
- The sweep runs after an outbox send, at most once a minute in each process. Call `useQueueOutbox().sweep()` from a Schedule when the app sends few jobs. `useQueueOutbox().list()` shows `pending`, `failed`, and `sent` jobs. `vitehub queue outbox list|sweep|retry` runs the same calls. Sent jobs are deleted after 7 days, or after their `dedupeFor` window when that ends later.
- Cloudflare D1 has no `db.transaction()`. Put the statement of `useQueue(name).stage(payload)` in `db.batch([...])`: the job is sent after the batch commits.
- The transaction must run on the Default Database. Without a Default Database, `capabilities.transaction` is `false` on every driver except postgres, and the outbox calls return `QUEUE_OUTBOX_UNAVAILABLE`.

## Run jobs in vite dev

In `vite dev` and `nuxt dev`, `useQueue(name).send()` stores the job in `.vitehub/data/queue` of the project and the dev server runs the Queue Definition, whatever the provider of the build. A Cloudflare or Vercel app needs no binding, credentials, or `wrangler dev`. The build output does not change: `vite build` still writes the Cloudflare or Vercel runtime.

The dev server follows the limits of the provider of the build and the `retries` of each Queue Definition, so a handler fails and retries in dev as it does on the host:

| Rule | Cloudflare | Vercel | Local |
| --- | --- | --- | --- |
| Largest `delay` | `"24h"` (86400 seconds) | `"7d"` (604800 seconds) | No limit |
| Retention | None | `retention` from `"1m"` to `"7d"`, default `"1d"` | None |
| Largest payload | 128 KB of JSON | 100 MB of JSON | No limit |
| Largest `sendBatch()` | 100 jobs, 256 KB | 100 jobs | No limit |
| Rejected options | `region`, `retention` | `contentType` | `contentType`, `region`, and `retention` on local |

The sources are the [Cloudflare Queues limits](https://developers.cloudflare.com/queues/platform/limits/), [Cloudflare batching and retries](https://developers.cloudflare.com/queues/configuration/batching-retries/), the [Vercel Queues concepts](https://vercel.com/docs/queues/concepts), and the [Vercel Queues limits](https://vercel.com/docs/queues/pricing#limits). A broken limit fails `useQueue(name).send()` with `QUEUE_PROVIDER_FAILED`, and `error.cause` names the limit. A rejected option fails with `QUEUE_OPERATION_UNSUPPORTED` and names the provider of the build.

Dev does not emulate these parts of the host:

- It delivers one job at a time per Queue Definition, up to `concurrency`. It has no Cloudflare batches, `max_batch_size`, or `max_batch_timeout`.
- It does not call `onError` or `callbackOptions`. A failed handler retries by the rules above, and a Queue error that a retry cannot fix makes the job dead at once.
- It keeps a dead job for inspection. Cloudflare deletes it, or moves it to a dead-letter queue, and Vercel deletes an expired job.
- The payload is a JSON copy. Cloudflare `contentType: "v8"` can send values that JSON cannot, such as a `Map`. The payload size is the JSON size, not the provider encoding.
- `idempotencyKey` deduplicates only while a job is pending or running. Vercel deduplicates for the retention, up to 24 hours. A `useQueue()` client has `driver: "local"`.

List, inspect, run again, and remove the stored jobs with the CLI. The commands call the `queue.jobs-list`, `queue.jobs-show`, `queue.jobs-retry`, and `queue.jobs-clear` operations of the running dev server, or of a deployed app with `--url`. The Console and agents run the same operations.

```sh
pnpm vitehub queue jobs list --state dead
pnpm vitehub queue jobs list --state dead --cursor <cursor>
pnpm vitehub queue jobs get <message-id>
pnpm vitehub queue jobs retry <message-id>
pnpm vitehub queue jobs retry --queue emails --state dead
pnpm vitehub queue jobs clear --state dead --yes
```

Keep any `--queue` and `--state` filters unchanged when passing a cursor to read the next page.

`--json` prints JSON. `jobs list` takes `--queue`, `--state`, `--limit` (1 to 1,000, default 1,000), and `--cursor`. A page has the newest jobs first. When older jobs exist, the output ends with `Next page: --cursor <cursor>`, and the JSON has a `cursor` field. Pass it as `--cursor` for the next page. The last page has no cursor. The `jobs()` call of the local and postgres engines takes the same `cursor` and `limit`, and `jobsPage()` returns `{ jobs, cursor? }`. `jobs retry` runs the job now: a dead job gets a new set of attempts, and a delayed job does not wait. `jobs retry --queue <name> --state dead` does this for every dead job of the queue, in batches of 500, and returns `{ retried, skipped }`. It skips a dead job when a live job, or a newer dead job, holds its `idempotencyKey`, and `skipped` lists the message IDs of those jobs. `jobs clear` removes pending and dead jobs, not running ones. It asks for confirmation on a terminal and needs `--yes` elsewhere. The handler of a successful job deletes it, so the list shows pending, running, and dead jobs. In `vite dev`, a plain `Error` from a handler shows its message and stack. A production server shows `Queue Delivery failed.` instead, because a message can hold private data; throw a `ViteHubError` to keep a code and message. The same commands work on a Node server with the local or postgres provider. Cloudflare and Vercel do not let the app read their queue, so the commands fail there with `QUEUE_JOBS_UNAVAILABLE`.

## Treat acceptance and delivery separately

`useQueue(name).send()` waits for provider enqueue and returns `[error, result]`. `result` is this portable value:

```ts
type QueueSendResult = {
  messageId?: string;
  status: "queued" | "duplicate" | "accepted";
};
```

ViteHub generates the message ID; an `id` option returns `QUEUE_OPERATION_UNSUPPORTED`. Pass `idempotencyKey`, and `dedupeFor` for a window such as `'24h'`, to deduplicate sends on the local, postgres, and Vercel providers, and on Cloudflare with a Default Database. When `send()` returns a `messageId`, the handler receives the same `id`. The local and postgres providers return the ID of the stored job, and Vercel returns the ID from its enqueue response. Cloudflare returns the ID that ViteHub puts in the message body, and the handler gets it as `id`. A `text` or `bytes` message has no room for it and gets the ID that Cloudflare assigns. `status` is `"queued"` for a new job. It is `"duplicate"` when the `idempotencyKey` is taken and the send stored nothing: the local and postgres providers then return the first job's ID, and Cloudflare returns no ID. Vercel dedupes on its side, so a send with `idempotencyKey` returns `"accepted"`: the job may be new or a duplicate. Queue handlers run later and return no value to the producer. Use a [Workflow](https://vitehub.dev/docs/workflows) when the caller needs a tracked run, durable steps, waits, or progress.

`useQueue(name).defer()` does not wait for provider acceptance. It schedules enqueue work through the current request's `waitUntil`, logs dispatch failures, and calls the Queue Definition's `onDispatchError` hook when present.

`useQueue(name).capabilities` tells what the active driver supports: the enqueue options `contentType`, `idempotency`, `region`, `retention`, and `transaction`, and `batch`, `deadLetter`, `jobs` and `stats`. `jobs` is `true` when `useQueue(name).jobs` can list, read, retry and clear the stored jobs, on the local and postgres drivers. `stats()` counts the pending, running and dead jobs there. A delay above `delay.max` returns `QUEUE_DELAY_TOO_LONG`. The [hosts page](https://vitehub.dev/docs/queue/hosts#capabilities) lists every flag for every driver. `delay.max` is the longest `delay` of the driver, `"24h"` on Cloudflare, `"365d"` on Netlify and `"7d"` on Vercel, or `false` when local and postgres have no limit. An option whose flag is `false` returns `QUEUE_OPERATION_UNSUPPORTED` with `operation`, `driver`, and `reason`, and sends nothing. The Cloudflare and Vercel client types come from `@vite-hub/queue/cloudflare` and `@vite-hub/queue/vercel`. `@vite-hub/queue/capabilities` exports the capabilities of each driver, which `vitehub inspect capabilities queue` prints.

On Cloudflare, `defineQueue({ maxBatchSize, maxBatchTimeout, deadLetter, retries: { delay } })` writes `max_batch_size`, `max_batch_timeout`, `dead_letter_queue` and `retry_delay` on the consumer. `deadLetter` is the name of another Queue Definition. Write each as a literal. `job.enqueuedAt` is the ISO time of the send, except on Netlify.

`sendBatch(items)` takes `{ payload, ...options }` items and returns `[error, { sent, errors }]`. A job that fails alone, for a payload that fails the schema, a delay above `delay.max`, an unsupported option or a Vercel rejection, goes to `errors` with its `index`, and the others are sent.

`defineQueue({ concurrency: 5, run })` runs at most 5 jobs of the queue at once. On Cloudflare and Vercel the limit is for the whole deployment: the Vercel trigger gets `maxConcurrency: 5`, and the Cloudflare consumer gets `max_concurrency: 1` and runs up to 5 jobs of a batch at once. On local and postgres the limit is per server process, and the default is 1. The build reads `concurrency` from a number literal in `export default defineQueue({ ... })`. `vitehub queue list` shows each queue's limit and its scope, `deployment` or `process`.

Set ViteHub's limit for one attempt with `defineQueue({ timeout: "30s", run })` (default `"15 minutes"`). When ViteHub enforces the limit, `job.signal` aborts and the attempt fails with `QUEUE_JOB_TIMEOUT`, freeing its slot and applying the provider's retry policy. A Vercel function or Cloudflare batch can reach its host limit first, with no abort notification or `QUEUE_JOB_TIMEOUT`. Choose a shorter timeout that leaves time for setup, other messages in the batch, and retry handling. A handler that ignores the signal keeps running and can overlap its retry. Pass `signal` to `fetch()` and other calls.

A failed job retries `retries.limit` times (default `3`) after `retries.delay` (default `"10 seconds"`), which doubles after each retry with the default `backoff: "exponential"`, grows by `retries.delay` with `"linear"`, and stays the same with `"constant"`. A wait is at most 12 hours. Every provider follows it: Cloudflare through `message.retry({ delaySeconds })` and the consumer's `max_retries`, which the build reads from a number literal in `export default defineQueue({ retries: { limit } })`, Vercel through the retry directive and the trigger's `maxDeliveries` (`retries.limit + 1`), and local and postgres through the next run time. `defineQueue({ retries: { limit: 10, delay: "30s" }, run })` keeps a job through an outage of hours.

When a job cannot run yet but nothing failed, return `job.retry({ delay: "5m" })` from the handler. `delay` is a duration or the `Date` to run at, at most 1 hour away, the Vercel limit. A longer delay throws `QUEUE_RETRY_DELAY_TOO_LONG`. ViteHub ignores the handler's result and runs the job again after the delay: Cloudflare through `message.retry({ delaySeconds })`, Vercel through the retry directive, and local and postgres through the next run time. The attempt counts against `retries.limit`. ViteHub logs no delivery error, and `onError` and `callbackOptions.retry` do not run. In the last attempt, `job.retry()` fails the job with `QUEUE_RETRY_EXHAUSTED`.

Set `retries.maxDelay`, such as `"5m"`, to cap the default wait. The backoff stops growing at that cap. Cloudflare and Vercel round the cap down to whole seconds. An explicit delay from `job.retry()` or an error hook does not use this cap.

Providers, the local one included, can retry failed delivery, so handlers must tolerate another invocation after a partial side effect. ViteHub does not expose an exactly-once delivery guarantee. Vercel sends an idempotency key, using the generated message ID by default; pass a stable application key when repeated enqueue attempts should share one key. Cloudflare deduplicates `idempotencyKey` in the Default Database for 24 hours, so protect non-repeatable side effects inside the handler.

On Cloudflare, successful handlers acknowledge the message. Failed handlers retry by default unless the error is a Queue error that a retry cannot fix or `onError` returns an explicit acknowledge or retry action. For `QUEUE_RETRY_EXHAUSTED`, ViteHub leaves the message to Cloudflare's retry limit so it can reach a configured dead-letter queue, unless `onError` overrides the action. On Vercel, `callbackOptions.retry` can return an explicit directive while retries remain. Returning nothing uses the Queue Definition's delay, capped at 1 hour and shortened if the message expires sooner. ViteHub acknowledges deliveries beyond the attempt limit without calling the handler. Application error codes do not choose retry policy, but an error with `isRetryable: false` fails the job at once.

`send()` and `sendBatch()` of `useQueue(name)` return `[error, data]`. `error.code` is `QUEUE_DELAY_TOO_LONG`, `QUEUE_IDEMPOTENCY_NEEDS_DATABASE`, `QUEUE_OPERATION_UNSUPPORTED`, `QUEUE_PROVIDER_FAILED`, `QUEUE_PROVIDER_INVALID_RESPONSE`, `QUEUE_TRANSACTION_DATABASE_MISMATCH`, or `RUNTIME_DURATION_INVALID`, and each error has `why`, `fix`, `docs`, and `cause`. Configuration errors, for example an unknown Queue name or a missing Cloudflare binding, throw. `JSON.stringify(error)` and Queue delivery reports omit `cause`, so keep credentials and provider responses there. Throw `ViteHubError` from a handler for an application code. See the [Queue error reference](https://vitehub.dev/docs/queue/limits-and-errors) for each code and the retry policy.

## Add a Queue from another plugin

A package can add a Queue Definition from its Vite plugin, so the app needs no file in `server/queues/`. Put the entry in `vitehub.queues`:

```ts
import { fileURLToPath } from "node:url"

import type { Plugin } from "vite"
import type { QueueContributingPlugin } from "@vite-hub/queue/vite"

export function webhooks(): Plugin & QueueContributingPlugin {
  return {
    name: "@acme/webhooks",
    vitehub: {
      queues: [{
        name: "acme-webhooks",
        definition: { module: fileURLToPath(new URL("./deliver.js", import.meta.url)) },
        reason: "Delivers webhooks after their delay.",
      }],
    },
  }
}
```

`definition.module` is an absolute path or `file:` URL of a module with `export default defineQueue(...)`. `vitehub.queues` can also be a function that gets `{ root, projectRoot, serverDirs }` and returns the list. Queue treats the entry like a discovered file: it goes in the registry and the generated types, and gets its Cloudflare binding, Vercel consumer route, provisioning, and inspection. `vitehub inspect` shows the plugin and the reason. A name that a file or another plugin also uses fails with `QUEUE_DEFINITION_DUPLICATE`, and an invalid entry fails with `QUEUE_CONTRIBUTION_INVALID`.

## Public imports

| Import                           | Purpose                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| `@vite-hub/queue`                | Queue Definitions, enqueue helpers, direct clients, host adapters, and public types |
| `@vite-hub/queue/vite`           | `hubQueue()`, the plugin that `vitehub({ queue })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). |
| `@vite-hub/queue/runtime/hosted` | Advanced hosted Vercel callback adapter                                             |

`@vite-hub/queue/internal/*` exists for generated framework integration. Application code should not import it.

## Go deeper

- [Queue guide](https://vitehub.dev/docs/queue)
- [Runtime and host support](https://vitehub.dev/docs/frameworks-hosts/support-matrix)
- [Definitions and discovery](https://vitehub.dev/docs/development/definition-discovery)
- [Public import paths](https://vitehub.dev/docs/reference/import-paths)


## Definition-owned dispatch types

The Vite Integration writes `.vitehub/queue.d.ts`. Include that file in your TypeScript project. The Nuxt Integration adds it to the generated type context. Names and payloads then come from the discovered Queue Definitions:

```ts
import { useQueue } from "@vite-hub/queue"

const [error] = await useQueue("welcome-email").send({ email: "ada@example.com" }, { delay: "1m" })
const queue = useQueue("welcome-email")
const [sendError] = await queue.send({ email: "ada@example.com" })
```

`QueueRegistry` is the generated definition map. `QueuePayload<"welcome-email">` extracts a payload type. The lookup also works with a generic name. `QueuePayload<"detect" | "capture">` is the union of those Queues' payload types. A missing name or wrong payload is a type error. Run Vite configuration or the Nuxt prepare step after you add a definition. For a standalone TypeScript host, you can extend `QueueRegistry` with `typeof import("./welcome.queue").default`.

When the name can refer to more than one queue, `send()`, `defer()`, `stage()`, and each item in `sendBatch()` require a payload that fits every possible queue. Check the handle's `name` before you send a payload for just one queue.

`useQueue(topic)` binds to one runtime name. You can also narrow `topic` before you call `useQueue(topic)`.

For a name read from external input, check it against your own list before you call `useQueue()`. At runtime, `send()` throws `QUEUE_DEFINITION_NOT_FOUND` for an unknown name. A Queue with a `schema` validates its payload at runtime. Validate external payloads in your application if the Queue has no schema.

This is a breaking change: replace `useQueue(name).send({ payload, ...options })` with `useQueue(name).send(payload, options)`. There is no envelope detection. Existing envelope objects are delivered whole as payloads.
