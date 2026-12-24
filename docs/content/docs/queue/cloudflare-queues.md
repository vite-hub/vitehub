---
title: Use Cloudflare Queues in a Vite app with ViteHub
description: Use Cloudflare Queues from a Vite app with ViteHub. Define a queue in one file, and the build writes the Worker producer and consumer config for you.
navigation.title: Cloudflare Queues
navigation.order: 10
icon: i-simple-icons-cloudflare
navigation.kind: Guide
---

Set `host: 'cloudflare'` in `vitehub()`, and add one file per queue in `server/queues/`. The files turn Queue on. A route calls `useQueue(name).send()` to send a job. The build writes each queue's producer binding and consumer into `.output/server/wrangler.json`. `vitehub provision run` creates the queues, and the same Worker runs the handler when Cloudflare delivers a batch.

## What Cloudflare Queues is

[Cloudflare Queues](https://developers.cloudflare.com/queues/) is the message queue of Cloudflare Workers, on the Free and Paid plans. A Worker sends messages through a producer binding. A consumer Worker gets them in batches, and Cloudflare retries failed messages.

## Set up Cloudflare Queues

### Enable Queue with the Cloudflare host

With pnpm 11 or later, first [set the Wrangler builds in `allowBuilds`](/docs/hosts/cloudflare#install-wrangler).

```bash [Terminal]
pnpm add vite-hub @vite-hub/queue
pnpm add -D wrangler
```

Set `host: 'cloudflare'` in your Nuxt or Vite config, as in [Deploy to Cloudflare](/docs/queue/get-started#deploy-to-cloudflare). The `cloudflare` host picks the Cloudflare Queue Provider and Worker output, and `vitehub()` includes the Nitro Vite plugin. Wrangler runs the built Worker locally and reads its logs. See [Queue configuration](/docs/queue/configure).

### Define and send a job

Create `server/queues/welcome-email.ts` and a route that calls `useQueue('welcome-email').send()`, as in [Get started](/docs/queue/get-started#define-the-job). Cloudflare can deliver the same message twice, so make side effects safe to repeat.

When Cloudflare accepts a job, `useQueue(name).send()` returns `[undefined, { status: 'queued', messageId }]`, not the handler's result. `messageId` is ViteHub's id; Cloudflare never sees it and gives the handler its own id.

Cloudflare accepts `delay`, such as `'1m'`, and `contentType` (`'bytes'`, `'json'`, `'text'`, or `'v8'`). To send many jobs at once, call `sendBatch()` on `useQueue('welcome-email')`. See [Queue server API](/docs/queue/server-api#queue-enqueue-options).

## What the build generates

ViteHub builds the Cloudflare names from the queue name and the app name. The app name comes from `vitehub({ name })`, then `WRANGLER_CI_OVERRIDE_NAME` in Workers Builds, then `package.json`. A linked app uses the [Cloudflare resource scope](/docs/hosts/cloudflare). For an app named `my-app`:

| Item | Value for `welcome-email` |
| --- | --- |
| Producer binding | `QUEUE_77656C636F6D652D656D61696C` |
| Queue name | `my-app-queue--77656c636f6d652d656d61696c` |
| Consumer | One `queues.consumers` entry for that queue |

The binding and Cloudflare queue name hold the queue name in hexadecimal. A Cloudflare queue name over 63 characters becomes a readable prefix plus a digest. Do not use these names in your code; pass the queue name to `useQueue(name).send()`. See [Cloudflare names](/docs/queue/configure#cloudflare-names).

Nitro's `cloudflare:queue` hook runs the consumer in the same Worker as your routes.

## Handle failed messages

A handler that returns acknowledges the message. One that throws gets a Cloudflare retry, except for Queue errors a retry cannot fix. For another action, return from `onError`:

- `'ack'` drops the message.
- `'retry'` retries it.
- `{ retry: { delay: '30s' } }` retries it later.
- Nothing keeps the default.

```ts [server/queues/welcome-email.ts]
import { defineQueue } from 'vite-hub/queue'
import { getViteHubErrorShape, ViteHubError } from 'vite-hub/runtime'

export default defineQueue<{ email: string }>({
  run: async ({ payload }) => {
    if (!payload.email.includes('@')) {
      throw new ViteHubError('WELCOME_INVALID_EMAIL', 'The welcome job has no valid email.')
    }
    // Send the email here
  },
  concurrency: 5,
  onError: error => getViteHubErrorShape(error)?.code === 'WELCOME_INVALID_EMAIL'
    ? 'ack'
    : { retry: { delay: '30s' } },
})
```

`concurrency: 5` lets at most 5 jobs of this queue run at once in the deployment. The build gives the queue one consumer (`max_concurrency: 1`), and that consumer runs up to 5 jobs of a batch at the same time. Without `concurrency`, Cloudflare scales consumers up by itself, and each consumer runs the jobs of its batch one by one. See [Queue Definition options](/docs/queue/configure#queue-definition-options) and [Handle failures](/docs/queue/server-api#handle-failures).

Wrangler does not inherit the top-level `queues` config in named environments. If you deploy with `wrangler deploy --env staging`, set `max_concurrency: 1` on the consumer in `env.staging.queues.consumers`. If you attach the consumer outside the generated Wrangler config, set its maximum concurrency to 1 where you manage it. Without this setting on the deployed consumer, `concurrency` limits jobs per batch, not per deployment.

## How to use Cloudflare Queues locally

`pnpm dev` runs jobs in the dev server, with no binding or account. It uses Cloudflare's defaults: 4 attempts, an instant retry, a `delay` of up to 24 hours, and payloads up to 128 KB. It does not run batches or call `onError`. See [Run the job in the dev server](/docs/queue/get-started#run-the-job-in-the-dev-server) and [Dev delivery](/docs/queue/limits-and-errors#dev-delivery).

To check the Cloudflare output, build and inspect the found queues and the config:

```bash [Terminal]
pnpm build
pnpm vitehub inspect definitions --kind queue
pnpm vitehub inspect output
```

The list must include `welcome-email`, and `.output/server/wrangler.json` must have `queues.producers` and `queues.consumers` entries. To run the built Worker and its batches on your machine, use Wrangler:

```bash [Terminal]
pnpm wrangler dev --config .output/server/wrangler.json
```

Wrangler runs them through Miniflare. See Cloudflare's [Queues local development](https://developers.cloudflare.com/queues/configuration/local-development/) for its limits.

## Deploy to Cloudflare

Follow [Deploy to Cloudflare](/docs/queue/get-started#deploy-to-cloudflare) to provision queues with `vitehub provision run --host cloudflare`, build, deploy, and tail Worker logs with Wrangler. See [Provisioning](/docs/development/provisioning) and [Cloudflare](/docs/hosts/cloudflare) for host setup.

## Cloudflare Queues limits

Cloudflare sets these limits. Read [Cloudflare Queues limits](https://developers.cloudflare.com/queues/platform/limits/) and [pricing](https://developers.cloudflare.com/queues/platform/pricing/) before production.

| Limit | Value |
| --- | --- |
| Message size | 128 KB, with about 100 bytes of internal metadata. |
| Batch size | 100 messages or 256 KB in total. |
| Delivery delay | Up to 24 hours. |
| Retries | Up to 100. |
| Message retention | 24 hours on Workers Free. Up to 14 days on Workers Paid. |
| Throughput | 5,000 messages per second per queue. |
| Consumer invocations | 250 at once. |
| Consumer duration | 15 minutes of wall clock time. |

ViteHub writes each consumer entry with the queue name only, so Cloudflare's default batch and retry settings apply and there is no dead letter queue. A queue name that needs a digest also needs the `nodejs_compat` flag, or the build fails with `QUEUE_CRYPTO_UNAVAILABLE`. See [Queue limits and errors](/docs/queue/limits-and-errors) for all error codes.

## Move the same queue to another host

The queue file and route stay the same. To move to Vercel Queues:

1. Change `host: 'cloudflare'` to `host: 'vercel'`.
2. Install `@vercel/queue`.
3. Remove `contentType` from `useQueue(name).send()` calls. Vercel returns `QUEUE_OPERATION_UNSUPPORTED` for it.
4. Replace `onError` with `callbackOptions.retry`, which returns `{ acknowledge: true }`, `{ afterSeconds }`, or `undefined`. `concurrency` stays the same: on Vercel it sets `maxConcurrency` on the trigger.

See [Vercel Queues](/docs/queue/vercel-queues) for all steps. Self-hosted Node uses the local driver. Deno has no Queue Provider. See [Queue hosts](/docs/queue/hosts) and the [runtime and host support matrix](/docs/hosts/support-matrix).
