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

For Vercel Queues, also install `@vercel/queue`, `@vercel/functions`, and dev types `@types/node` and `@types/ws`. For Netlify, install `@netlify/async-workloads` and turn on the Async Workloads extension for the site in the Netlify UI.

## Build the first Queue Definition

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

Run `pnpm vite build` to emit `.vitehub/queue/registry.mjs` and the host output (for Cloudflare, `.output/server/wrangler.json` producer and consumer entries). Do not import `.vitehub` or `dist` files from application code.

## User reference

- [Queue configuration](https://vitehub.dev/docs/queue/configure) for Vite options, drivers (`cloudflare`, `netlify`, `vercel`, `local`, `postgres`), Queue Definition options (`schema`, `concurrency`, `retries`, `timeout`, `maxBatchSize`, `maxBatchTimeout`, `deadLetter`, `onError`, `callbackOptions`, `onDispatchError`), and [contributing Queues from a package](https://vitehub.dev/docs/queue/configure#contribute-queues-from-a-package) (`vitehub.queues`).
- [Queue server API](https://vitehub.dev/docs/queue/server-api) for `useQueue(name)` (`send()`, `sendBatch()`, `defer()`, `stage()`, `jobs`, `stats()`, `capabilities`), `useQueueOutbox()`, [transactional sends](https://vitehub.dev/docs/queue/server-api#send-after-a-database-commit), `dedupeFor`, `job.retry()`, and [Definition-owned dispatch types](https://vitehub.dev/docs/queue/server-api#definition-owned-dispatch-types) (`.vitehub/queue.d.ts`, `QueueRegistry`, `QueuePayload`).
- [Queue hosts](https://vitehub.dev/docs/queue/hosts) for [host capabilities](https://vitehub.dev/docs/queue/hosts#capabilities), [dev server execution and `vitehub queue` CLI](https://vitehub.dev/docs/queue/hosts#develop-locally), [multi-instance Postgres](https://vitehub.dev/docs/queue/hosts#run-on-several-node-instances), and [Netlify Async Workloads](https://vitehub.dev/docs/queue/hosts#run-on-netlify).
- [Queue limits and errors](https://vitehub.dev/docs/queue/limits-and-errors) for `QUEUE_*` error codes, retry policy, [Local delivery](https://vitehub.dev/docs/queue/limits-and-errors#local-delivery), [Postgres delivery](https://vitehub.dev/docs/queue/limits-and-errors#postgres-delivery), and [Dev delivery](https://vitehub.dev/docs/queue/limits-and-errors#dev-delivery).

## Contributor contracts and internal notes

- **Postgres locking and env**: The first Postgres server creates `vitehub_queue_jobs` and its indexes under `pg_advisory_xact_lock`, and workers claim jobs with `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)`. A `QUEUE_WORKERS` value other than `true` or `false` stops the server with `QUEUE_WORKERS_INVALID`.
- **Engine job inspection**: The `jobs()` call of the local and postgres engines accepts `cursor` and `limit`, and `jobsPage()` returns `{ jobs, cursor? }`. CLI and Console commands run `queue.jobs-list`, `queue.jobs-show`, `queue.jobs-retry`, and `queue.jobs-clear`.
- **Capabilities and error overrides**: `@vite-hub/queue/capabilities` exports driver capabilities for `vitehub inspect capabilities queue`; `@vite-hub/queue/cloudflare` and `@vite-hub/queue/vercel` export host client types. In a handler, an error with `isRetryable: false` fails the job at once. `JSON.stringify(error)` and Queue delivery reports omit `cause`, so keep credentials and provider responses there.
- **Dispatch and delivery**: `defer()` does not wait for provider acceptance; it enqueues through the current request's `waitUntil` and logs dispatch failures. Vercel sends the generated message ID as the idempotency key by default, so pass a stable key when repeated sends should share one. On Vercel, ViteHub acknowledges deliveries beyond the attempt limit without calling the handler. When a production server reopens a dev store, it redacts stored errors without a code.

## Public imports

| Import                           | Purpose                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| `@vite-hub/queue`                | Queue Definitions, enqueue helpers, direct clients, host adapters, and public types |
| `@vite-hub/queue/vite`           | `hubQueue()`, the plugin that `vitehub({ queue })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040). |
| `@vite-hub/queue/runtime/hosted` | Advanced hosted Vercel callback adapter                                             |

`@vite-hub/queue/internal/*` exists for generated framework integration. Application code should not import it.

## Go deeper

- [Queue guide](https://vitehub.dev/docs/queue)
- [Runtime and host support](https://vitehub.dev/docs/hosts/support-matrix)
- [Definitions and discovery](https://vitehub.dev/docs/development/definition-discovery)
- [Public import paths](https://vitehub.dev/docs/reference/import-paths)
