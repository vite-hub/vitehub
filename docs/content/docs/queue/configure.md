---
title: Queue configuration
description: Configure the Queue Vite Integration, Queue drivers, generated names, and Queue Definitions.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configure the Vite Integration

A file in `server/queues/` turns on Queue, so you do not add a `queue` option. Set `queue` to an object only to change the options below, or `queue: false` to keep Queue off. The `host` picks the Queue Provider (the service that stores and delivers jobs).

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare' },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare' })],
})
```
:::
::

With `vitehub()`, the host sets `driver`, and on Cloudflare the app name sets `namePrefix`. On a Node server, ViteHub picks `postgres` when the app has a Postgres Default Database, else `local`. To pick it yourself, set `queue: { driver: 'postgres' }` or `queue: { driver: 'local' }`:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { queue: { driver: 'postgres' } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ queue: { driver: 'postgres' } })],
})
```
:::
::

Set other Queue options directly in `vitehub({ queue: { ... } })` or the Nuxt `vitehub.queue` object. An option that you set wins over the host:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'vercel', queue: { driver: 'vercel', region: 'iad1' } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'vercel', queue: { driver: 'vercel', region: 'iad1' } })],
})
```
:::
::

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `driver` | `'cloudflare' \| 'vercel' \| 'local' \| 'postgres'` | inferred | The Queue Provider. Cloudflare on Cloudflare hosting, and Vercel for other production builds. On a Node server, `postgres` with a Postgres Default Database, else `local`. `cloudflare` and `vercel` fail on another hosted host, because their Queues deliver jobs only to their own platform. Netlify and Deno have no driver, so set `queue: false` there. |
| `cache` | `boolean` | `true` | Reuses named QueueClients where the driver allows it. Cloudflare clients still read the request's binding on each request. |
| `binding` | `string` | derived | Cloudflare only. Overrides the generated binding name. Works with one Queue Definition only. |
| `namePrefix` | `string` | none | Cloudflare only. Prefix of generated queue names: `<namePrefix>queue--<hex-name>`. |
| `region` | `string` | resolved at runtime | Vercel only. Default Vercel Queue region. |
| `base` | `string` | `.vitehub/data/queue` | Local only. Folder of stored jobs, relative to the server's working directory. |

### `queue: false`

Turns Queue off. The server then has no Queue runtime, so `useQueue(name).send()` throws `QUEUE_DEFINITION_NOT_FOUND`. It adds no Vercel consumer functions. In Vitest, the generated test setup installs the `false` config, so Queue calls throw `QUEUE_DISABLED`.

## Drivers

| Driver | Configure with | Generated output | Notes |
| --- | --- | --- | --- |
| Cloudflare | `queue: { driver: 'cloudflare' }` | Worker queue handler and `wrangler.json` `queues.producers` / `queues.consumers` entries. | Uses the request's queue bindings. Supports `contentType` and `delay`. |
| Vercel | `queue: { driver: 'vercel', region?: string }` | One Nitro route per Queue Definition with a Vercel queue trigger. | Needs `@vercel/queue` and `@vercel/functions` in the app. Supports idempotency, region, retention, and delay. |
| Local | `queue: { driver: 'local', base?: string }` | A Nitro plugin that runs stored jobs in the server process. | Default of the Node host without a Postgres Database. Supports `delay` and `idempotencyKey`. Jobs stay on one host. `pnpm dev` uses it for every driver, with that driver's rules. |
| Postgres | `queue: { driver: 'postgres' }` | A Nitro plugin that starts workers in each server process and stops them when Nitro closes. | Default of the Node host with a Postgres Default Database. Uses the Default Database's connection. `QUEUE_POSTGRES_URL` overrides it, and an explicit driver without a Postgres Database needs it. Every instance runs jobs. Supports `delay` and `idempotencyKey`. Runs on the Database's postgres.js or node-postgres client. `QUEUE_POSTGRES_URL` needs `postgres`. |

ViteHub has no Queue Provider for Deno. The local driver keeps jobs on one host, so read [Local delivery](/docs/queue/limits-and-errors#local-delivery) before you run more than one server. For more than one Node server, use the postgres driver: see [Postgres delivery](/docs/queue/limits-and-errors#postgres-delivery). Check the [support matrix](/docs/frameworks-hosts/support-matrix) before you pick a host.

### Cloudflare names

Without `binding`, the binding comes from the queue name, such as `QUEUE_77656C636F6D65` for `welcome`. Cloudflare queue names are `<namePrefix>queue--<hex-name>`. A name over 63 characters becomes a readable prefix plus a digest. Do not depend on these names. Call `useQueue(name).send()` with the queue name.

### Vercel region and topics

Without `region`, ViteHub reads `QUEUE_REGION`, then `VERCEL_REGION`, then the headers of a Vercel request.

Vercel topic names are `topic--<hex-name>`. Do not depend on them. Call `useQueue(name).send()` with the queue name.

## Define a queue

::copy-prompt
Add a Queue Definition to this app in `server/queues/`, and turn on Queue if it is off. Follow https://vitehub.dev/docs/queue/configure#define-a-queue
::

Create a Queue Definition (the file that handles one queue's jobs) in `server/queues/<name>.ts` or `src/<name>.queue.ts`.

```ts [server/queues/welcome-email.ts] fragment
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ email: string }>({
  run: async ({ payload }) => {
    await sendWelcomeEmail(payload.email)
  },
})
```

The file path gives the queue name. Runtime helpers call this file `welcome-email`.

## Queue Definition options

Put the options next to `run` in the object that you pass to `defineQueue()`.

```ts [server/queues/report.ts] fragment
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ reportId: string }>({
  run: async ({ payload }) => {
    await buildReport(payload.reportId)
  },
  concurrency: 5,
})
```

| Option | Type | Provider | Description |
| --- | --- | --- | --- |
| `run` | `(job) => unknown \| Promise<unknown>` | All | Runs one job. Required. See [Queue job](/docs/queue/server-api#queue-job). |
| `schema` | `StandardSchemaV1` | All | Checks the payload of each `send()`, such as a Valibot or Zod schema. A payload that fails returns `QUEUE_PAYLOAD_INVALID` and sends nothing. `run` gets the schema output type. See [Check the payload](/docs/queue/server-api#check-the-payload). |
| `cache` | `boolean` | All | Overrides QueueClient caching for this queue. |
| `concurrency` | `number` | All | The most jobs of this queue that run at the same time. On Cloudflare and Vercel the limit is for the whole deployment: Vercel gets `maxConcurrency` on the trigger, and Cloudflare gets one consumer (`max_concurrency: 1`) that runs up to this many jobs of a batch at once. On local and postgres the limit is per server process. A whole number, at least `1`. When you do not set it, Cloudflare and Vercel use the host default, and local and postgres run one job at a time. |
| `maxBatchSize` | `number` | Cloudflare | The most messages in one batch, from 1 to 100. Cloudflare's default is 10. Write it as a number in `export default defineQueue({ ... })`: the build reads it from the file and writes `max_batch_size` on the consumer. |
| `maxBatchTimeout` | `Duration` | Cloudflare | The longest wait before a batch that is not full is delivered, from `'0s'` to `'60s'`. Cloudflare's default is 5 seconds. The build writes `max_batch_timeout` on the consumer. |
| `deadLetter` | `string` | Cloudflare | The name of another Queue Definition. A job that fails its last retry goes to it. The build writes `dead_letter_queue` on the consumer. The other drivers keep dead jobs (local, postgres) or stop the job (Vercel, Netlify). See [`capabilities`](/docs/queue/hosts#capabilities). |
| `onError` | `(error, message, batch) => 'ack' \| 'retry' \| { retry: { delay?: Duration } } \| void` | Cloudflare | Handles delivery errors. See [Handle failures](/docs/queue/server-api#handle-failures). |
| `callbackOptions` | `{ retry?: VercelQueueRetryHandler, visibilityTimeoutSeconds?: number }` | Vercel | Callback options for `@vercel/queue` for this queue. |
| `onDispatchError` | `(error, context) => unknown \| Promise<unknown>` | All | Handles dispatch errors from `useQueue(name).defer()`, not delivery errors. |
| `retries` | `{ limit?: number, delay?: Duration, backoff?: 'constant' \| 'linear' \| 'exponential', maxDelay?: Duration }` | All | How a failed job retries. `limit` is the number of retries after the first attempt, from 0 to 100. Default `3`. `delay` is the wait before the first retry. Default `'10 seconds'`. `backoff: 'exponential'`, the default, doubles the wait after each retry. `'linear'` waits `delay` times the retry number. `'constant'` keeps it. `maxDelay` is the longest wait, such as `'5m'`: the backoff stops growing there. A wait is at most 12 hours, or 1 hour on Vercel, where message expiry can shorten it further. See [Retry a failed job](/docs/queue/server-api#retry-a-failed-job). |
| `timeout` | `Duration` | All | ViteHub's time limit for one attempt, such as `'30s'` or `'5 minutes'`. Default `'15 minutes'`. A host can stop the attempt before ViteHub reaches this limit. See [Time out a job](/docs/queue/server-api#time-out-a-job). |

On Cloudflare and Vercel, default-export the Queue options as an object literal or pass the literal directly to a default-exported `defineQueue` call. A value, the `retries` object, or the whole options object can be a top-level `const` of the file, or an export of a file that it imports with a relative path, and an object can spread such a constant. Do not use computed keys, values from calls or packages, or `let`. The build reads `concurrency`, `maxBatchSize`, `maxBatchTimeout`, `deadLetter`, `retries.limit`, and `retries.delay` from the file. On Cloudflare it writes them on the consumer as `max_concurrency`, `max_batch_size`, `max_batch_timeout`, `dead_letter_queue`, `max_retries`, and `retry_delay`. On Vercel it writes `maxConcurrency` and `maxDeliveries` (`retries.limit` plus 1) on the queue trigger. Options that the build cannot read fail it with `QUEUE_BUILD_OPTIONS_UNREADABLE`, and a value that is not a number fails it with `QUEUE_CONCURRENCY_INVALID`, `QUEUE_MAX_BATCH_SIZE_INVALID`, `QUEUE_BATCH_TIMEOUT_INVALID`, `QUEUE_DEAD_LETTER_INVALID`, `QUEUE_RETRIES_DELAY_INVALID`, or `QUEUE_RETRIES_LIMIT_INVALID`. If you keep a Wrangler consumer for the same queue, match the options that you set. This includes these keys on matching consumers in named environments. Other consumer settings are kept.

On Cloudflare, the deployment-wide limit requires `max_concurrency: 1` on the deployed consumer. Wrangler does not inherit the generated top-level consumer in named environments. Set the cap in the environment you deploy or on the consumer you manage separately. Without the cap, `concurrency` applies per batch.

## Contribute Queues from a package

A package can add a queue from its Vite plugin, so apps do not write `server/queues/<name>.ts`. Add `vitehub.queues` to the plugin:

```ts [my-package/vite.ts] fragment
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import type { QueueContributingPlugin } from '@vite-hub/queue/vite'

export function myPackage(): Plugin & QueueContributingPlugin {
  return {
    name: 'my-package/vite',
    vitehub: {
      queues: [{
        name: 'my-package-deliveries',
        definition: { module: fileURLToPath(new URL('./deliver.js', import.meta.url)) },
        reason: 'Delivers webhooks after their delay.',
      }],
    },
  }
}
```

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Queue name for `useQueue(name).send()` and provider output. Letters, numbers, `.`, `_`, `-`, and `/`. |
| `definition.module` | `string` | Absolute file path or `file:` URL of a module with `export default defineQueue(...)`. |
| `definition.export` | `string` | Must be `default`. Default `default`. |
| `reason` | `string` | Optional. Why the package adds it. Shown by `vitehub inspect definitions` and the Console. |

`vitehub.queues` accepts an array or a factory, which can be async and gets `{ root, projectRoot, serverDirs }`. A package queue works like a `server/queues/` file on every host: it gets the generated types, a Cloudflare binding and consumer, a Vercel consumer route, provisioning, and the local or postgres worker on Node.

Build errors:

- `QUEUE_DEFINITION_DUPLICATE`: the name is already used by a file or another plugin. The message names both.
- `QUEUE_CONTRIBUTION_INVALID`: the entry is invalid, or the module does not exist.

`collectQueueContributions(plugins, context)` from `@vite-hub/queue/vite` returns the checked list for other build steps.
