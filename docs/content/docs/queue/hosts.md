---
title: Queue hosts
description: Run Queue jobs in the dev server, check discovery, and inspect the Nitro output for Cloudflare, Netlify, and Vercel.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Capabilities

This table lists what each host supports. `useQueue(name).capabilities` reports what is available in the running app: `idempotency` is false on Cloudflare without a Default Database, and `jobs` and `stats` are false in test mode. Unsupported operations return `QUEUE_OPERATION_UNSUPPORTED`; attempting a Cloudflare send with an idempotency key and no Default Database returns `QUEUE_IDEMPOTENCY_NEEDS_DATABASE`. A test checks the table against the host capabilities. A delay above `delay.max` returns `QUEUE_DELAY_TOO_LONG`. For a longer wait, start a Workflow and call `step.sleep()`.

| Capability | Cloudflare | Netlify | Vercel | Local (`vite dev`) | Postgres |
| --- | --- | --- | --- | --- | --- |
| `batch` | Yes. `maxBatchSize` and `maxBatchTimeout` set the consumer. | No. Netlify runs each event alone. | No. Vercel delivers one job at a time. | No. The local driver runs one job at a time. | No. The postgres driver runs one job at a time. |
| `contentType` | Yes | No. Netlify sends JSON. | No. Vercel sends JSON. | No. The local driver keeps JSON. | No. The postgres driver keeps JSON. |
| `deadLetter` | Yes. `deadLetter` sets `dead_letter_queue`. | No. Netlify has no dead letter queue. | No. Vercel stops a job after `maxDeliveries`. | No. Read dead jobs with `jobs.list()`. | No. Read dead jobs with `jobs.list()`. |
| `delay` | 24h | 365d | 7d | Unlimited | Unlimited |
| `idempotency` | Yes, with a Default Database. `dedupeFor` sets the window of a key. | No. Each send makes a new event. | Yes. `dedupeFor` can be up to 24 hours or the `retention`. | Yes. `dedupeFor` holds a key after the job has run. | Yes. `dedupeFor` holds a key after the job has run. |
| `jobClaims` | No. Cloudflare does not expose active worker claims. | No. Netlify does not expose active worker claims. | No. Vercel does not expose active worker claims. | Yes. Running jobs include `claim` with `claimedAt` and `holder`. | Yes. Running jobs include `claim` with `claimedAt`, `expiresAt`, and `holder`. |
| `jobs` | No. Read jobs in the Cloudflare dashboard. | No. Read events in the Netlify UI. | No. Read jobs in the Vercel dashboard. | Yes | Yes |
| `region` | No. Cloudflare picks the location. | No. Netlify uses the region of the site. | Yes | No. The local driver runs in this process. | No. The postgres driver uses one database. |
| `retention` | No. Cloudflare sets it on the queue. | No. Netlify keeps an event until it runs. | Yes | No. The local driver keeps a job until it runs. | No. The postgres driver keeps a job until it runs. |
| `stats` | No. The binding cannot count jobs. | No. Netlify has no count call. | No. Vercel has no count call. | Yes | Yes |
| `transaction` | No. With a Default Database, its outbox sends the job after the commit. | No. With a Default Database, its outbox sends the job after the commit. | No. With a Default Database, its outbox sends the job after the commit. | No. With a Default Database, its outbox sends the job after the commit. | Yes, in the jobs table. |

## Consumer options on each host

`defineQueue()` takes the options that the build writes on the host. Write each as a literal in `export default defineQueue({ ... })`, because the build reads the file.

::tabs
:::tabs-item{label="Cloudflare"}
The build writes one consumer per queue in `wrangler.json`.

| Option | Consumer key |
| --- | --- |
| `maxBatchSize` | `max_batch_size`, from 1 to 100. |
| `maxBatchTimeout` | `max_batch_timeout`, from `"0s"` to `"60s"`. |
| `deadLetter` | `dead_letter_queue`. The value is the name of another Queue Definition. |
| `retries.limit` | `max_retries`. |
| `retries.delay` | `retry_delay`, at most `"12h"`. |
| `concurrency` | `max_concurrency`. |

`job.enqueuedAt` is the time that Cloudflare gives the message.
:::

:::tabs-item{label="Netlify"}
`batch`, `deadLetter` and `stats` are not supported. Netlify runs each event alone, so `maxBatchSize`, `maxBatchTimeout` and `concurrency` have no effect. `job.enqueuedAt` is not set.
:::

:::tabs-item{label="Vercel"}
`retries.limit` sets `maxDeliveries` on the trigger, and `concurrency` sets `maxConcurrency`. `batch`, `deadLetter` and `stats` are not supported. `job.enqueuedAt` is the `createdAt` that Vercel gives the job.
:::

:::tabs-item{label="Local"}
`vite dev` and tests follow the rules of the build's host. `stats()` returns the pending, running and dead jobs of the queue, and `jobs.list({ state: "dead" })` reads the dead jobs. `job.enqueuedAt` is the time of the send.
:::

:::tabs-item{label="Postgres"}
`stats()` and `jobs` read the `vitehub_queue_jobs` table. `job.enqueuedAt` is the time the row was created.
:::
::

## Develop locally

`pnpm dev` runs Queue jobs in the dev server for every host. `useQueue(name).send()` stores the job in `.vitehub/data/queue`, and the dev server runs your queue file. Cloudflare, Netlify, and Vercel apps need no binding or credentials. Dev follows the delay and size rules of the build's provider and the `retries` of each Queue Definition, so a handler fails and retries as on the host. See [Dev delivery](/docs/queue/limits-and-errors#dev-delivery) for the rules and gaps.

```bash [Terminal]
pnpm vitehub queue list
pnpm vitehub queue jobs list
pnpm vitehub queue jobs get <message-id>
pnpm vitehub queue jobs retry <message-id>
pnpm vitehub queue jobs retry --queue welcome-email --state dead
pnpm vitehub queue jobs clear --state dead --yes
```

- `queue list` shows `driver: "local"`, the job folder, `durability: "single-host"`, `deadLimit` (dead jobs kept per queue), and the pending, running, and dead jobs of each queue. In a Cloudflare, Netlify, or Vercel app, also `rules`, the build's driver.
- `queue jobs list` shows each stored job with its attempts and last error, newest first, at most 1,000 per page. When more exist, it prints `Next page: --cursor <cursor>`; pass that cursor and keep any `--queue` and `--state` filters unchanged. `--limit` sets a smaller page. `queue jobs get` adds the payload.
- `queue jobs retry` runs a job now. A dead job gets new attempts. With `--queue <name> --state dead`, it retries every dead job of that queue in batches of 500. It skips a dead job when a live job, or a newer dead job, holds its `idempotencyKey`, and prints the skipped message IDs.
- `queue jobs clear` removes pending and dead jobs. It asks to confirm on a terminal and needs `--yes` elsewhere.

Each command takes `--json`, and `--url` for a deployed app. The Console and agents run the same `queue.jobs-*` operations.

With `host: 'node'` and no Postgres Database, the built server also uses the local provider, in Docker and in a StackBlitz WebContainer too. Jobs survive a restart on the same disk. In Docker, mount `.vitehub/data` as a volume, or a new container loses them. Run one server process per folder. [Local delivery](/docs/queue/limits-and-errors#local-delivery) lists the retry and dead-job rules.

## Run on several Node instances

With `host: 'node'` and a Postgres Default Database, the build uses the postgres provider. Each server process uses the Default Database's connection and takes due jobs from the `vitehub_queue_jobs` table. `QUEUE_POSTGRES_URL` on the server overrides the connection. All instances share the jobs, so a job that instance A accepts can run on instance B. `pnpm dev` keeps jobs in `.vitehub/data/queue` with the same retry rules, so dev needs no Postgres. See [Postgres delivery](/docs/queue/limits-and-errors#postgres-delivery) for the rules.

To keep jobs off your web servers, set `QUEUE_WORKERS=false` on them. They still send jobs, and only the servers without it run them, so web requests and jobs scale apart with the same build.

`vitehub queue list` shows `driver: "postgres"`, the table and its database without the password, `durability: "shared"`, and `workers`, which is `false` on a server with `QUEUE_WORKERS=false`. The `queue jobs` commands and the Console read and change the jobs in Postgres, so any instance shows the jobs of all instances.

For Cloudflare, Netlify, or Vercel, build to check the Nitro output. A plain Node process, such as a `tsx` script, skips Vite discovery and the generated registry, so `useQueue(name).send()` finds no queue files there.

```bash [Terminal]
pnpm add vite-hub @vite-hub/queue
pnpm vite build
pnpm vitehub inspect definitions --kind queue
```

The build writes `.vitehub/queue/registry.mjs`. `vitehub inspect definitions` lists the queues that ViteHub found. Then check the Nitro output of your driver.

| Provider | Output to inspect |
| --- | --- |
| Cloudflare | `.output/server/wrangler.json` queue producers and consumers. |
| Netlify | `.netlify/v1/vitehub-queue/vitehub-queue--<hex>.mjs`, one Async Workloads function per queue, and `build.functions` in `.netlify/v1/config.json`. |
| Vercel | `.vercel/output/functions/api/vitehub/queues/vercel/<name>.func/.vc-config.json` queue triggers. |

To typecheck generated Queue files on Vercel, set `lib: ['DOM', 'ESNext']` and `types: ['node']` in `tsconfig.json`.

For fast unit tests, test the code your handler calls. `pnpm dev` tests sending and delivery together with the provider's rules. To test the provider itself, run the built Worker with `wrangler dev`, or deploy.

## Run on Netlify

On the Netlify host, Queue uses [Netlify Async Workloads](https://docs.netlify.com/build/async-workloads/). Netlify keeps each job until it runs, so durability comes from Netlify. `queue: true` selects the `netlify` driver.

1. Turn on the Async Workloads extension for the team and the site in the Netlify UI. The build cannot check it. Without it, `useQueue(name).send()` fails with [`QUEUE_NETLIFY_SEND_REFUSED`](/docs/queue/diagnostics/queue_netlify_send_refused), and the build log says so once.
2. Add the client to the app: `pnpm add @netlify/async-workloads`.
3. In the repository's root `netlify.toml`, set `base` under `[build]` (use `"."` for the repository root). In the site's `netlify.toml`, set `directory` under `[functions]` to the generated directory relative to that base. Use `".netlify/v1/vitehub-queue"` if the app and base are the same directory, or for example `"apps/shop/.netlify/v1/vitehub-queue"` if the base is the repository root and the app lives in `apps/shop`.
4. Deploy. `vitehub inspect definitions --kind queue` lists the queues of the build.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'netlify', queue: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'netlify', queue: true })],
})
```
:::
::

How ViteHub maps a job:

- `useQueue(name).send()` sends one Async Workloads event, named after the queue. The message ID is the event ID.
- `delay` becomes `delayUntil`, up to 365 days.
- `retries.limit` becomes `maxRetries` of the workload. If the server reports a handler failure or `job.retry()`, the workload uses the Queue Definition's retry delay or the delay passed to `job.retry()`. If delivery fails before the server can reply (for example, on a timeout), Netlify uses its default backoff.
- The Netlify dashboard shows the events and their state. The `queue jobs` commands fail with `QUEUE_JOBS_UNAVAILABLE`.

Limits:

- Netlify starts due jobs from a scheduler that runs once per minute. A delayed job, or a retry, can run 1 to 2 minutes after its time.
- One attempt must finish in about 26 seconds, the limit of a normal Async Workloads function.
- `concurrency` and `maxBatchSize` have no effect. Netlify runs each event alone.
- The site cannot use a different functions directory. The explicit `netlify.toml` setting takes precedence over the UI setting so the extension finds the generated workloads. Missing or conflicting settings fail with [`QUEUE_NETLIFY_FUNCTIONS_DIRECTORY_TAKEN`](/docs/queue/diagnostics/queue_netlify_functions_directory_taken).
- The Async Workloads build step finds no workload when the Netlify CLI runs on Node 24 or newer. Netlify CI runs that step on its own Node. For `netlify deploy --build` on your computer, run the Netlify CLI on Node 22.

## Host output

Nitro is the only host output. The Queue package finds your queues, generates a registry, and adds delivery to the Nitro config.

| Provider | Output |
| --- | --- |
| Cloudflare | `wrangler.json` queue producers and consumers. Nitro's `cloudflare:queue` hook runs the consumer. |
| Netlify | One Async Workloads function per queue in `.netlify/v1/vitehub-queue/`, and the Nitro route `/api/vitehub/queues/netlify`. Each function sends its event to that route, which runs your queue file in the Nitro server. |
| Vercel | One Nitro route per queue under `/api/vitehub/queues/vercel/`. `vercel.functionRules` gives each route its queue trigger, so Nitro writes one function per queue. |
| Local | The Queue Nitro plugin. It reads `.vitehub/data/queue` at server start and runs due jobs. `pnpm dev` uses it for every provider. The build keeps the output above. |
| Postgres | The Queue Nitro plugin. It creates the jobs table at server start, takes due jobs, and drains running jobs when Nitro closes. |

Do not import generated files in app code.

## Preview deployments

- A Cloudflare Version URL uses the production resources of its Worker version, so it sends to **production queues** ([Compare workflows](https://developers.cloudflare.com/workers/previews/compare-workflows/)).
- Two Cloudflare Previews that bind one queue name send to the same queue ([Resources and isolation](https://developers.cloudflare.com/workers/previews/resources/)).
- For a Preview, declare queue producers in `previews.queues.producers` of your Wrangler config. ViteHub does not write that block, and Cloudflare accepts no consumers there ([Previews configuration](https://developers.cloudflare.com/workers/previews/configuration/)).
- For a separate preview Worker, set `queue.namePrefix` in its build.

See [Tidepool](https://github.com/vite-hub/tidepool) for four queues that run on Cloudflare, Vercel, and Docker.

Read [Preview deployments share data](/docs/development/provisioning#preview-deployments-share-data).
