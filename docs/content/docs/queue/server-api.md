---
title: Queue server API
description: Enqueue Queue Jobs, handle delivery failures, and use the Queue Runtime Helpers from server code.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

Queue runs on Cloudflare, on Vercel, or on a Node server, where the server processes run jobs from Postgres or from local files. Do [Get started](/docs/queue/get-started) first to set up the `welcome-email` queue used below.

## Public imports

Set `queue: true` in your ViteHub config, then import from `vite-hub/queue`. Route examples use Nitro file routing and explicit H3 imports.

| Import | Use |
| --- | --- |
| `defineQueue` from `vite-hub/queue` | Declare a Queue Definition (one queue file). |
| `sendQueue`, `deferQueue`, `useQueue` from `vite-hub/queue` | Send jobs and get queue clients, with typed names and payloads. |
| `dynamicQueue` from `vite-hub/queue` | Send jobs or get clients for names from outside input. |
| `createQueueClient` from `vite-hub/queue` | Create a direct provider QueueClient. |
| `createQueueMessageId` from `vite-hub/queue` | Make a message id, with an optional prefix. |
| `QueueErrorCode`, `CloudflareQueueErrorCode`, `VercelQueueErrorCode` from `vite-hub/queue` | Types of the `error.code` that a send returns. See [Queue errors](/docs/queue/limits-and-errors). |
| `ViteHubError` and `getViteHubErrorShape` from `vite-hub/runtime` | Throw app failures from a handler and read their code. |
| `handleHostedVercelQueueCallback` from `@vite-hub/queue/runtime/hosted` | Host helper for generated output. Install `@vercel/functions` if you import the Vercel runtime. |

`vite-hub/queue` also exports the option, client, job, provider, registry, and result types. `@vite-hub/queue` has the same APIs for owner packages. Its `@vite-hub/queue/vite` path exports the plugin that `vitehub({ queue })` adds. `vite-hub` sets these up for apps. Nuxt apps use `vite-hub/nuxt`. Generated output imports the Queue runtime modules by file path. They are not package exports.

## Queue job

The handler gets one job in the same shape on every provider. The examples on this page enqueue the `welcome-email` Definition from Get started:

```ts [server/queues/welcome-email.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ email: string }>({
  handler: async ({ payload, id }) => {
    console.log(`Processing welcome job ${id} for ${payload.email}`)
  },
})
```

| Field | Type | Description |
| --- | --- | --- |
| `payload` | `TPayload` | The payload you sent. |
| `id` | `string` | The message id. On the local and postgres providers and on Vercel, it is the `messageId` that `sendQueue()` returned. Cloudflare assigns its own id. |
| `attempts` | `number` | Number of delivery attempts. |
| `metadata` | `unknown` | Provider delivery metadata, if any. |
| `retry` | `(options: { delay: number \| Duration }) => void` | Runs the job again after `delay`, with no error. See [Retry a job later](#retry-a-job-later). |
| `signal` | `AbortSignal` | Aborts when ViteHub enforces the Queue Definition's `timeout`, or when the postgres provider finds that another worker took the job's claim ([`QUEUE_CLAIM_LOST`](/docs/queue/limits-and-errors#postgres-delivery)). A host can stop the attempt before the signal aborts. |

`sendQueue()` does not return the handler's result.

### Retry a failed job

A failed job retries 3 times by default, after 10, 20, and 40 seconds. Set `retries` in the Queue Definition to change this. Every provider follows it, in `vite dev` too:

```ts [server/queues/send-invoice.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ url: string }>({
  retries: { limit: 10, delay: '30s', backoff: 'exponential', maxDelay: '10m' },
  handler: async ({ payload }) => {
    const response = await fetch(payload.url, { method: 'POST' })
    if (!response.ok) throw new Error(`The invoice service returned ${response.status}.`)
  },
})
```

`limit` is the number of retries after the first attempt, from 0 to 100. `delay` is the wait before the first retry. `backoff: 'exponential'` doubles the wait after each retry, and `'constant'` keeps it the same. `maxDelay` caps the default wait on every provider. Above, the waits are 30 seconds, 1, 2, 4, and 8 minutes, then 10 minutes for each next retry. A wait is at most 12 hours. On Vercel, ViteHub limits the default wait to 1 hour and shortens it further if the message expires sooner. If there is no time left to retry, ViteHub acknowledges the job.

On Cloudflare, the build writes `limit` as `max_retries` on the consumer, so write it as a number in `export default defineQueue({ ... })`. When the job has no retries left, Cloudflare and Vercel drop it, and local and postgres keep it as a dead job.

Cloudflare and Vercel round `maxDelay` down to whole seconds. For example, `'1500ms'` caps the default wait at 1 second, and `'500ms'` requests no delay. An explicit delay from `job.retry()` or an error hook does not use this cap.

### Retry a job later

When the job cannot run yet, but nothing failed, return `job.retry({ delay })`. For example, a report service can answer `202` while the report is not ready:

```ts [server/queues/fetch-report.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ url: string }>({
  retries: { limit: 10 },
  handler: async (job) => {
    const response = await fetch(job.payload.url, { signal: job.signal })
    if (response.status === 202) return job.retry({ delay: '5m' })
    if (!response.ok) throw new Error(`The report service returned ${response.status}.`)
  },
})
```

`delay` is a number of seconds or a duration such as `'5m'`. ViteHub ignores the handler's result and runs the job again after the delay. The attempt counts against `retries.limit`, so the next attempt has a higher `job.attempts`. This is not an error: ViteHub logs no delivery error, and `onError` and `callbackOptions.retry` do not run.

- In the last attempt, `job.retry()` fails the job with [`QUEUE_RETRY_EXHAUSTED`](/docs/queue/diagnostics/queue_retry_exhausted). On Cloudflare, ViteHub leaves the message to Cloudflare's retry limit so it can reach a configured dead-letter queue, unless `onError` overrides the action. Other providers handle it like other [Queue errors that a retry cannot fix](/docs/queue/limits-and-errors#errors-in-a-queue-handler).
- The longest delay is 1 hour, because that is the longest wait on Vercel. A longer delay throws [`QUEUE_RETRY_DELAY_TOO_LONG`](/docs/queue/diagnostics/queue_retry_delay_too_long). To wait longer, call `job.retry()` again in the next attempt.

Cloudflare retries the message with `message.retry({ delaySeconds })`. Vercel changes the visibility of the message, and waits less when the message expires sooner. Local and postgres keep the job with its next run time.

### Handle failures

Providers can retry a failed delivery, so a handler must be safe to run again after a partial side effect. ViteHub does not promise exactly-once delivery.

| Provider | Default | Override |
| --- | --- | --- |
| Cloudflare | Success acknowledges the message. Failure retries after the `retries` delay, except for [Queue errors that a retry cannot fix](/docs/queue/limits-and-errors#errors-in-a-queue-handler). For `QUEUE_RETRY_EXHAUSTED`, Cloudflare handles the final delivery. | Return `'ack'`, `'retry'`, or `{ retry: { delay: '30s' } }` from `onError`, or `void` for the default. |
| Local and postgres | Success removes the job. Failure runs it again after the `retries` delay. After the last retry, or a [Queue error that a retry cannot fix](/docs/queue/limits-and-errors#errors-in-a-queue-handler), it becomes a dead job. | None. No `onError` or `callbackOptions.retry`. |
| Vercel | When the callback returns `undefined`, ViteHub retries after the `retries` delay. It acknowledges the job after the last attempt and for [Queue errors that a retry cannot fix](/docs/queue/limits-and-errors#errors-in-a-queue-handler). Redeliveries over the limit do not run the handler. | Return a directive from `callbackOptions.retry` while retries remain, or `void` for the default. A directive cannot extend the attempt limit. |

In `vite dev`, Cloudflare and Vercel apps run jobs with the local provider and the `retries` of the Queue Definition, without `onError` or `callbackOptions.retry`. See [Dev delivery](/docs/queue/limits-and-errors#dev-delivery).

### Time out a job

The Queue Definition's `timeout` sets ViteHub's limit for one attempt, 15 minutes by default. When ViteHub enforces the limit, it aborts `job.signal` and fails the attempt with `QUEUE_JOB_TIMEOUT`. The provider applies its retry policy and frees the slot. Pass the signal to `fetch()` and other calls that accept one:

```ts [server/queues/sync-invoices.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ url: string }>({
  timeout: '30s',
  handler: async ({ payload, signal }) => {
    await fetch(payload.url, { method: 'POST', signal })
  },
})
```

On Vercel, the function's duration limit also applies. On Cloudflare, the invocation limit covers the whole batch, so earlier messages can use up time a later message needs. If the host stops the invocation first, ViteHub cannot guarantee an abort notification or `QUEUE_JOB_TIMEOUT`. Set a shorter `timeout` that leaves room for setup, other messages in the batch, and retry handling. For example, with a 60-second function limit, a `30s` timeout leaves 30 seconds for setup and failure handling.

JavaScript cannot stop a function from the outside. A handler that ignores the signal keeps running after its attempt fails, so it can overlap its own retry. Make such a handler idempotent, or check `signal.aborted` between its steps.

Throw `ViteHubError` to give a failure a stable code. The code does not choose the retry policy. Use `onError` or `callbackOptions.retry` for that.

```ts [server/queues/image-expiry.ts] fragment
import { getViteHubErrorShape, ViteHubError } from 'vite-hub/runtime'
import { defineQueue } from 'vite-hub/queue'
import { deleteImage } from '../utils/images'

export default defineQueue<{ key?: string }>({
  handler: async ({ payload }) => {
    if (!payload.key) {
      throw new ViteHubError('EXPIRY_INVALID_PAYLOAD', 'Image expiry payload requires a key.', {
        details: { field: 'key' },
      })
    }

    try {
      await deleteImage(payload.key)
    }
    catch (cause) {
      throw new ViteHubError('EXPIRY_FAILED', 'Image expiry failed.', {
        cause,
        details: { key: payload.key },
      })
    }
  },
  onError: error => getViteHubErrorShape(error)?.code === 'EXPIRY_INVALID_PAYLOAD' ? 'ack' : undefined,
  callbackOptions: {
    retry: error => getViteHubErrorShape(error)?.code === 'EXPIRY_INVALID_PAYLOAD'
      ? { acknowledge: true }
      : undefined,
  },
})
```

`deleteImage` is your helper in `server/utils/images.ts`. It must handle an image that an earlier attempt already deleted.

Error codes and details are public. Keep credentials, provider responses, and private resource locations in `cause`. ViteHub reports each failed delivery before it picks a provider action. A report has the queue, safe message ids, attempt count, `code`, `details` of a `ViteHubError`, `docs` and `fix` of a Queue error, and retry policy. It never includes `cause` or unsafe ids.

## Enqueue work

Call `sendQueue()` in server code, with the payload and the options as separate arguments. This example delays delivery by 60 seconds on any provider.

```ts [server/api/signup.post.ts]
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'
import { sendQueue } from 'vite-hub/queue'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ email?: unknown }>(event)
  if (typeof body?.email !== 'string' || !body.email.trim()) {
    throw new HTTPError({ status: 400, message: 'Send a non-empty email.' })
  }

  const [error, result] = await sendQueue('welcome-email', { email: body.email.trim() }, {
    delay: '1m',
  })
  if (error) throw error
  return result
})
```

The result confirms that the provider accepted the job, not that it ran. ViteHub never reads options from the payload, so payload fields such as `payload`, `region`, and `id` stay your data.

## See enqueued jobs on each request

With the evlog Nitro module, added through `vitehub({ observability })` or by hand, each request that enqueues jobs gets a `queue` field on its wide event:

```json
{ "path": "/api/signup", "status": 200, "queue": { "enqueued": 1, "jobIds": ["queue_4f1c9a2e-0b6d-4c1e-9a57-2d8f3b6e1c40"] } }
```

`enqueued` counts the jobs that the provider accepted. `jobIds` lists the first 20 message IDs. Cloudflare returns no message ID, so its jobs only add to `enqueued`. `deferQueue()` sends after the response, so it adds nothing.

## Queue enqueue options

If the provider does not support an option, it returns `QUEUE_UNSUPPORTED_OPTION` without sending the job. `delay` must be a valid [duration string](/docs/runtime/helpers#write-a-time-as-a-duration). Where the provider supports `retention`, it accepts a valid duration string or a finite, non-negative number of seconds. An invalid value for either supported option returns [`RUNTIME_DURATION_INVALID`](/docs/runtime/diagnostics/runtime_duration_invalid) without sending the job.

### Shared options

| Option | Type | Description |
| --- | --- | --- |
| `delay` | `Duration` | Time before delivery, such as `'30s'`, `'5m'`, or `'1 day'`. A number fails with `RUNTIME_DURATION_INVALID`. Cloudflare and Vercel round up to whole seconds. |

### Cloudflare options

| Option | Type | Description |
| --- | --- | --- |
| `contentType` | `'bytes' \| 'json' \| 'text' \| 'v8'` | Message content type. Not on Vercel or the local provider. |

Cloudflare accepts the shared options and `contentType`. Guard side effects that must not repeat inside the handler.

### Vercel options

Vercel only. The app needs `host: 'vercel'`, Queue on, `@vercel/queue`, and a deployed Queue callback. See [Vercel](/docs/frameworks-hosts/vercel) and [Queue hosts](/docs/queue/hosts).

| Option | Type | Description |
| --- | --- | --- |
| `idempotencyKey` | `string` | A send with the same key does not add a second job. |
| `region` | `string` | Send region for this job. |
| `retention` | `Duration \| number` | How long Vercel keeps the job, such as `'1h'`, or a number of seconds. |

To make repeated sends share a key, pass a stable key of your own:

```ts [server/utils/enqueue-welcome.ts]
import { sendQueue } from 'vite-hub/queue'

export async function enqueueWelcome(email: string) {
  const [error, result] = await sendQueue('welcome-email', { email }, {
    idempotencyKey: `welcome:${email}`,
  })
  if (error) throw error
  return result
}
```

The local provider also accepts `idempotencyKey`. While a pending or running job has the same key, `sendQueue()` returns that job's message ID and stores nothing. A dead job frees its key. It rejects `region` and `retention`.

Cloudflare accepts `idempotencyKey` on single sends when the app has a Default Database, on D1 or Postgres. ViteHub claims the key in the Database and sends only when the claim is new. A repeat of an accepted send returns `status: 'queued'` without sending again. If the first send is still in progress, retry with the same key after a `QUEUE_PROVIDER_FAILED` with cause `DATABASE_IDEMPOTENCY_IN_PROGRESS`. A key holds for 24 hours after acceptance. A failed send frees the key. Without a Default Database, `sendQueue()` returns `QUEUE_IDEMPOTENCY_NEEDS_DATABASE`, including in dev and test mode. Cloudflare rejects `idempotencyKey` in `sendBatch()`, and rejects `region` and `retention` on all sends. Deduplication does not make a handler run exactly once, so keep handlers safe to retry.

### Postgres options

Postgres only. The app needs `driver: 'postgres'`. See [Postgres delivery](/docs/queue/limits-and-errors#postgres-delivery).

| Option | Type | Description |
| --- | --- | --- |
| `idempotencyKey` | `string` | A send with the key of a pending or running job returns that job's message ID and adds no job. |
| `transaction` | `QueueTransaction` | The `tx` of a Drizzle `db.transaction()`. The job is saved in that transaction, so it exists only when the transaction commits. |

Pass `transaction` when a job must exist only if your own rows are saved:

```ts [server/api/orders.post.ts] fragment
import { defineEventHandler } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'
import { sendQueue } from 'vite-hub/queue'

export default defineEventHandler(async () => {
  const { db, schema } = useDatabase('default')
  return await db.transaction(async (tx) => {
    const [order] = await tx.insert(schema.orders).values({ status: 'paid' }).returning()
    const [error] = await sendQueue('send-receipt', { orderId: order.id }, { transaction: tx })
    if (error) throw error
    return order
  })
})
```

If the transaction rolls back, the job is gone too. After the commit, a worker runs it. The insert and the `NOTIFY` that wakes the workers run on the connection of `tx`, and Postgres delivers the `NOTIFY` only at the commit.

Await the send inside `db.transaction()` on a ViteHub Postgres Database. Both postgres.js and node-postgres work. The transaction must reach the database that holds the jobs: the Default Database, or the database of `QUEUE_POSTGRES_URL` when it is set. An ended transaction or a transaction that does not reach the jobs table returns [`QUEUE_TRANSACTION_DATABASE_MISMATCH`](/docs/queue/diagnostics/queue_transaction_database_mismatch) and saves nothing. The delay starts at the send, not at the start of the transaction.

Cloudflare, Vercel, the local provider (including `vite dev`), and the Queue test client return `QUEUE_UNSUPPORTED_OPTION`. `sendBatch()` and `deferQueue()` reject `transaction` on every provider. `deferQueue()` sends after the response, when the transaction has ended.

## Runtime helpers

### `sendQueue(name, payload, options?)`

Sends one job and returns `[error, result]`.

```ts [examples/send-queue.ts]
import { sendQueue } from 'vite-hub/queue'

const [error, result] = await sendQueue('welcome-email', { email: 'ava@example.com' }, { delay: '1m' })
if (error) {
  error.code // 'QUEUE_PROVIDER_FAILED' | 'QUEUE_PROVIDER_INVALID_RESPONSE' | 'QUEUE_TRANSACTION_DATABASE_MISMATCH' | 'QUEUE_UNSUPPORTED_OPTION' | 'RUNTIME_DURATION_INVALID'
}
```

Returns a `Promise<Result<QueueSendResult, QueueErrorCode>>`, with `Result` from `vite-hub/runtime`. The success value:

```ts [examples/queue-send-result.ts]
type QueueSendResult = {
  messageId?: string
  status: 'queued'
}
```

Config errors, such as an unknown queue name or a missing Cloudflare binding, throw. See [Queue limits and errors](/docs/queue/limits-and-errors).

`status: 'queued'` means accepted on every provider. ViteHub does not take a message id from the caller: an `id` option returns `QUEUE_UNSUPPORTED_OPTION`. Use `idempotencyKey` to deduplicate sends. When `messageId` is set, the handler gets the same value as `id`. The local and postgres providers return the id of the stored job. Vercel returns its message id, or `undefined` when it accepts the job for later processing. Cloudflare returns no `messageId`, because its binding does not report the id that the handler gets.

### `deferQueue(name, payload, options?)`

Sends the job through the request's `waitUntil` and returns `void`.

```ts [examples/defer-queue.ts]
import { deferQueue } from 'vite-hub/queue'

deferQueue('welcome-email', { email: 'ava@example.com' })
```

Use it when the host has `waitUntil` and the response must not wait for the provider. A return does not mean the provider accepted the job. ViteHub logs send failures and passes them to the queue's `onDispatchError`, if set. Its options are `QueueDeferOptions`, which has no `transaction`. Call `sendQueue()` to send in a transaction.

### `useQueue(name)`

Returns the client of a queue at once. `send()` and `sendBatch()` load the provider on the first call and return `[error, result]`. Config errors, such as an unknown queue name, reject that call. `client.provider` names the provider. You can create the client at module scope, but read `provider` and send only after the server starts, such as in a request handler. Before that, they throw [`QUEUE_RUNTIME_NOT_INSTALLED`](/docs/queue/limits-and-errors#queue_runtime_not_installed). For the provider's own object, such as the Cloudflare binding, use [`createQueueClient()`](#createqueueclientoptions).

```ts [examples/use-queue.ts]
import { useQueue } from 'vite-hub/queue'

const queue = useQueue('welcome-email')
const [error] = await queue.send({ email: 'ava@example.com' })
if (error) throw error
```

| Method | Returns | `error.code` |
| --- | --- | --- |
| `send()` on Cloudflare | `Result<QueueSendResult, CloudflareQueueErrorCode>` | `QUEUE_PROVIDER_FAILED`, `QUEUE_UNSUPPORTED_OPTION`, `RUNTIME_DURATION_INVALID` |
| `sendBatch()` on Cloudflare | `Result<QueueSendResult[], CloudflareQueueErrorCode>` | `QUEUE_PROVIDER_FAILED`, `QUEUE_UNSUPPORTED_OPTION`, `RUNTIME_DURATION_INVALID` |
| `send()` on Vercel | `Result<QueueSendResult, VercelQueueErrorCode>` | `QUEUE_PROVIDER_FAILED`, `QUEUE_PROVIDER_INVALID_RESPONSE`, `QUEUE_UNSUPPORTED_OPTION`, `RUNTIME_DURATION_INVALID` |
| `sendBatch()` on Vercel | `Result<QueueSendResult[], VercelQueueErrorCode>` | `QUEUE_PROVIDER_FAILED`, `QUEUE_PROVIDER_INVALID_RESPONSE`, `QUEUE_UNSUPPORTED_OPTION`, `RUNTIME_DURATION_INVALID` |

For Vercel batch retries, give each job the same `idempotencyKey` from the first attempt. Without one, each call makes a new key, so retries are not deduplicated, also after a request failure.

### `dynamicQueue`

Use `dynamicQueue.send(name, payload, options?)`, `dynamicQueue.defer()`, or `dynamicQueue.use()` for names from outside input. They check at runtime that the queue exists, but not the payload shape. Validate outside data yourself.

### `createQueueClient(options)`

Creates a provider QueueClient directly. Most apps use `sendQueue()` or `useQueue()` instead. A direct client has no Queue Definition, so it accepts any payload.

A Cloudflare direct client needs a binding object, here `binding` from the Worker host.

```ts [examples/cloudflare-client.ts] fragment
import { createQueueClient } from 'vite-hub/queue'

await createQueueClient({
  driver: 'cloudflare',
  binding,
})
```

A Vercel direct client needs an existing topic. Use your own topic and region.

```ts [examples/vercel-client.ts]
import { createQueueClient } from 'vite-hub/queue'

await createQueueClient({
  driver: 'vercel',
  topic: 'topic--77656c636f6d65',
  region: 'iad1',
})
```

## Definition-owned dispatch types

The Vite plugin writes `.vitehub/queue.d.ts`. The `vite-hub/tsconfig` setup in [Installation](/docs/getting-started/installation) loads it. With your own TypeScript config, include this file. Nuxt adds it for you. Names and payloads then come from your queue files:

```ts [examples/typed-dispatch.ts]
import { sendQueue, useQueue } from 'vite-hub/queue'

const [error] = await sendQueue('welcome-email', { email: 'ada@example.com' }, { delay: '1m' })
if (error) throw error
const queue = useQueue('welcome-email')
const [sendError] = await queue.send({ email: 'ada@example.com' })
if (sendError) throw sendError
```

`QueueRegistry` is the generated map of queues. `QueuePayload<'welcome-email'>` gets a payload type. A missing name or wrong payload is a type error. Run Vite or Nuxt prepare after you add a queue. For a standalone TypeScript host, extend `QueueRegistry` with `typeof import('./welcome.queue').default`.

::note
The payload and the options are separate arguments: `sendQueue(name, payload, options)` and `client.send(payload, options)`. An object such as `{ payload, delay }` in the payload argument is sent whole as the payload.
::
