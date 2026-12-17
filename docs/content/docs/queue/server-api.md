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
| `useQueue` from `vite-hub/queue` | Get the handle of a queue, with typed names and payloads. |
| `createQueueMessageId` from `vite-hub/queue` | Make a message id, with an optional prefix. |
| `QueueErrorCode`, `QueueCapabilities`, `QueueHandle` from `vite-hub/queue` | Types of the `error.code` that a send returns. See [Queue errors](/docs/queue/limits-and-errors). |
| `ViteHubError` and `getViteHubErrorShape` from `vite-hub/runtime` | Throw app failures from a handler and read their code. |
| `handleHostedVercelQueueCallback` from `@vite-hub/queue/runtime/hosted` | Host helper for generated output. Install `@vercel/functions` if you import the Vercel runtime. |

`vite-hub/queue` also exports the option, client, job, provider, registry, and result types. `@vite-hub/queue` has the same APIs for owner packages. Its `@vite-hub/queue/vite` path exports the plugin that `vitehub({ queue })` adds. `vite-hub` sets these up for apps. Nuxt apps use `vite-hub/nuxt`. Generated output imports the Queue runtime modules by file path. They are not package exports.

## Queue job

The handler gets one job in the same shape on every provider. The examples on this page enqueue the `welcome-email` Definition from Get started:

```ts [server/queues/welcome-email.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ email: string }>({
  run: async ({ payload, id }) => {
    console.log(`Processing welcome job ${id} for ${payload.email}`)
  },
})
```

| Field | Type | Description |
| --- | --- | --- |
| `payload` | `TPayload` | The payload you sent. |
| `id` | `string` | The message id. When `useQueue(name).send()` returns a `messageId`, it matches the job's `id`. On Cloudflare, ViteHub wraps the body of a `json` or `v8` message with the id, and the consumer unwraps it. A message that a `text` or `bytes` send made, or one that another producer sent, gets the id that Cloudflare assigns. |
| `attempts` | `number` | Number of delivery attempts. |
| `enqueuedAt` | `Date \| undefined` | When the job was sent. Cloudflare, Vercel, local and postgres set it. Netlify does not. |
| `metadata` | `unknown` | Provider delivery metadata, if any. |
| `retry` | `(options: { delay: Duration \| Date }) => void` | Runs the job again after `delay`, with no error. See [Retry a job later](#retry-a-job-later). |
| `signal` | `AbortSignal` | Aborts when ViteHub enforces the Queue Definition's `timeout`, or when the postgres provider finds that another worker took the job's claim ([`QUEUE_CLAIM_LOST`](/docs/queue/limits-and-errors#postgres-delivery)). A host can stop the attempt before the signal aborts. |

`useQueue(name).send()` does not return the handler's result.

### Check the payload

Set `schema` to a [Standard Schema](https://standardschema.dev), such as a Valibot or Zod schema. `send()`, `sendBatch()` and `defer()` check each payload before they send it. A payload that fails returns [`QUEUE_PAYLOAD_INVALID`](/docs/queue/diagnostics/queue_payload_invalid) with the failing paths in `error.data.issues`, and ViteHub sends nothing. `run` gets the output type of the schema:

```ts [server/queues/welcome-email.ts]
import * as v from 'valibot'
import { defineQueue } from 'vite-hub/queue'

export default defineQueue({
  schema: v.object({ email: v.pipe(v.string(), v.email()) }),
  run: async ({ payload }) => {
    console.log(`Welcome ${payload.email}`)
  },
})
```

### Retry a failed job

A failed job retries 3 times by default, after 10, 20, and 40 seconds. Set `retries` in the Queue Definition to change this. Every provider follows it, in `vite dev` too:

```ts [server/queues/send-invoice.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ url: string }>({
  retries: { limit: 10, delay: '30s', backoff: 'exponential', maxDelay: '10m' },
  run: async ({ payload }) => {
    const response = await fetch(payload.url, { method: 'POST' })
    if (!response.ok) throw new Error(`The invoice service returned ${response.status}.`)
  },
})
```

`limit` is the number of retries after the first attempt, from 0 to 100. `delay` is the wait before the first retry. `backoff: 'exponential'` doubles the wait after each retry, `'linear'` waits `delay` times the retry number, and `'constant'` keeps it the same. `maxDelay` caps the default wait on every provider. Above, the waits are 30 seconds, 1, 2, 4, and 8 minutes, then 10 minutes for each next retry. A wait is at most 12 hours. On Vercel, ViteHub limits the default wait to 1 hour and shortens it further if the message expires sooner. If there is no time left to retry, ViteHub acknowledges the job.

On Cloudflare, the build writes `limit` as `max_retries` on the consumer, so write it as a number in `export default defineQueue({ ... })`. When the job has no retries left, Cloudflare and Vercel drop it, and local and postgres keep it as a dead job.

Cloudflare and Vercel round `maxDelay` down to whole seconds. For example, `'1500ms'` caps the default wait at 1 second, and `'500ms'` requests no delay. An explicit delay from `job.retry()` or an error hook does not use this cap.

### Retry a job later

When the job cannot run yet, but nothing failed, return `job.retry({ delay })`. For example, a report service can answer `202` while the report is not ready:

```ts [server/queues/fetch-report.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ url: string }>({
  retries: { limit: 10 },
  run: async (job) => {
    const response = await fetch(job.payload.url, { signal: job.signal })
    if (response.status === 202) return job.retry({ delay: '5m' })
    if (!response.ok) throw new Error(`The report service returned ${response.status}.`)
  },
})
```

`delay` is a duration such as `'5m'`, or the `Date` to run at. A number fails with [`RUNTIME_DURATION_INVALID`](/docs/development/runtime-diagnostics/runtime_duration_invalid). ViteHub ignores the handler's result and runs the job again after the delay. The attempt counts against `retries.limit`, so the next attempt has a higher `job.attempts`. This is not an error: ViteHub logs no delivery error, and `onError` and `callbackOptions.retry` do not run.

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
  run: async ({ payload, signal }) => {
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
  run: async ({ payload }) => {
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

Call `useQueue(name).send()` in server code, with the payload and the options as separate arguments. This example delays delivery by 60 seconds on any provider.

```ts [server/api/signup.post.ts]
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'
import { useQueue } from 'vite-hub/queue'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ email?: unknown }>(event)
  if (typeof body?.email !== 'string' || !body.email.trim()) {
    throw new HTTPError({ status: 400, message: 'Send a non-empty email.' })
  }

  const [error, result] = await useQueue('welcome-email').send({ email: body.email.trim() }, {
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

`enqueued` counts the jobs that the provider accepted. `jobIds` lists the first 20 message IDs. Cloudflare returns no message ID, so its jobs only add to `enqueued`. `defer()` sends after the response, so it adds nothing.

## Queue enqueue options

If the driver does not support an option, it returns `QUEUE_OPERATION_UNSUPPORTED` without sending the job. See [`capabilities`](#usequeuenamecapabilities). `delay` must be a valid [duration string](/docs/reference/helpers#write-a-time-as-a-duration) or a `Date`. Where the provider supports `retention`, it must be a valid duration string. A number or an invalid string returns [`RUNTIME_DURATION_INVALID`](/docs/development/runtime-diagnostics/runtime_duration_invalid), and an invalid `Date` returns [`RUNTIME_DELAY_INVALID`](/docs/development/runtime-diagnostics/runtime_delay_invalid), without sending the job.

### Shared options

| Option | Type | Description |
| --- | --- | --- |
| `delay` | `Duration \| Date` | Time before delivery, such as `'30s'`, `'5m'`, or `'1 day'`, or the `Date` to deliver at. A `Date` in the past sends at once. A number fails with `RUNTIME_DURATION_INVALID`. Cloudflare and Vercel round up to whole seconds. `capabilities.delay.max` is the longest delay of the driver. |
| `dedupeFor` | `Duration` | How long the `idempotencyKey` of this send holds, such as `'24h'`. It needs `idempotencyKey`, or the send returns `QUEUE_DEDUPE_NEEDS_KEY`. See [Hold a key for a window](#hold-a-key-for-a-window). Not in `sendBatch()`.

### Cloudflare options

| Option | Type | Description |
| --- | --- | --- |
| `contentType` | `'bytes' \| 'json' \| 'text' \| 'v8'` | Message content type. Not on Vercel or the local provider. |

Cloudflare accepts the shared options and `contentType`. Guard side effects that must not repeat inside the handler.

### Vercel options

Vercel only. The app needs `host: 'vercel'`, Queue on, `@vercel/queue`, and a deployed Queue callback. See [Vercel](/docs/hosts/vercel) and [Queue hosts](/docs/queue/hosts).

| Option | Type | Description |
| --- | --- | --- |
| `idempotencyKey` | `string` | A send with the same key does not add a second job. |
| `region` | `string` | Send region for this job. |
| `retention` | `Duration` | How long Vercel keeps the job, such as `'1h'`. |

To make repeated sends share a key, pass a stable key of your own:

```ts [server/utils/enqueue-welcome.ts]
import { useQueue } from 'vite-hub/queue'

export async function enqueueWelcome(email: string) {
  const [error, result] = await useQueue('welcome-email').send({ email }, {
    idempotencyKey: `welcome:${email}`,
  })
  if (error) throw error
  return result
}
```

The local provider also accepts `idempotencyKey`. While a pending or running job has the same key, `useQueue(name).send()` returns that job's message ID and stores nothing. A dead job frees its key. It rejects `region` and `retention`.

Cloudflare accepts `idempotencyKey` on single sends when the app has a Default Database, on D1 or Postgres. ViteHub claims the key in the Database and sends only when the claim is new. A repeat of an accepted send returns `status: 'duplicate'` without sending again. If the first send is still in progress, retry with the same key after a `QUEUE_PROVIDER_FAILED` with cause `DATABASE_IDEMPOTENCY_IN_PROGRESS`. A key holds for 24 hours after acceptance, or for `dedupeFor`. A failed send frees the key. Without a Default Database, `send()` returns `QUEUE_IDEMPOTENCY_NEEDS_DATABASE`, including in dev and test mode. Cloudflare rejects `idempotencyKey` in `sendBatch()`, and rejects `region` and `retention` on all sends. Deduplication does not make a handler run exactly once, so keep handlers safe to retry.

### Postgres options

Postgres only. The app needs `driver: 'postgres'`. See [Postgres delivery](/docs/queue/limits-and-errors#postgres-delivery).

| Option | Type | Description |
| --- | --- | --- |
| `idempotencyKey` | `string` | A send with the key of a pending or running job returns that job's message ID and adds no job. |

### Send after a Database commit

| Option | Type | Description |
| --- | --- | --- |
| `transaction` | `QueueTransaction` | The `tx` of `db.transaction()` on the Default Database. The job is sent only when the transaction commits. |

Pass `transaction` when a job must exist only if your own rows are saved. It works on every driver and every Database with `db.transaction()`: Postgres, PGlite, libSQL, and SQLite.

```ts [server/api/orders.post.ts] fragment
import { defineEventHandler } from 'vite-hub/server'
import { useDatabase } from 'vite-hub/database'
import { useQueue } from 'vite-hub/queue'

export default defineEventHandler(async () => {
  const { db, schema } = useDatabase('default')
  return await db.transaction(async (tx) => {
    const [order] = await tx.insert(schema.orders).values({ status: 'paid' }).returning()
    const [error] = await useQueue('send-receipt').send({ orderId: order.id }, { transaction: tx })
    if (error) throw error
    return order
  })
})
```

If the transaction rolls back, ViteHub sends nothing. Await the send inside the callback. An ended transaction, or a value that is not the `tx` of a ViteHub Database, returns [`QUEUE_TRANSACTION_DATABASE_MISMATCH`](/docs/queue/diagnostics/queue_transaction_database_mismatch) and saves nothing.

The driver decides how:

| Driver | How the job waits for the commit |
| --- | --- |
| Postgres | The job goes into the jobs table in the transaction, and a worker runs it after the commit. The `NOTIFY` that wakes the workers runs on the connection of `tx`. The transaction must reach the jobs table: the Default Database, or the database of `QUEUE_POSTGRES_URL`. |
| Cloudflare, Vercel, Netlify, local, and `vite dev` | The job goes into the outbox of the Default Database in the transaction. After the commit, `await db.transaction()` sends it to the driver, then resolves. The result has `outboxId` and no `messageId`. |

The Postgres driver accepts transactions from postgres.js and node-postgres. It checks `isDatabaseTransaction(tx, 'postgresql')`, so passing a SQLite transaction returns `QUEUE_TRANSACTION_DATABASE_MISMATCH`. For this driver, the delay starts at the send, not at the start of the transaction.

The outbox is the table `vitehub_outbox` in the Default Database. The first send creates it in the transaction. [Events](/docs/database/events) use the same table, and the Queue outbox calls skip their rows. A transaction from another Database returns `QUEUE_TRANSACTION_DATABASE_MISMATCH` and saves nothing. Without a Default Database, `capabilities.transaction` is `false` on every driver except Postgres, and `send()` returns `QUEUE_OPERATION_UNSUPPORTED`.

A job in the outbox is sent at least once:

- When the send to the driver fails, or the process stops after the commit and before the send, the job stays `pending`. The next sweep sends it. It waits 30 seconds, then twice as long after each failed send, at most one hour.
- After 10 failed sends the job is `failed`, and the sweep stops. `useQueueOutbox().retry(id)` or `vitehub queue outbox retry <id>` makes it pending again.
- The outbox passes an idempotency key to the driver: the `idempotencyKey` of the send, or the outbox ID when the send sets `dedupeFor` or omits `idempotencyKey`. With `dedupeFor`, a retry uses the same outbox ID, and a replacement job uses a new one. Cloudflare, Vercel, Postgres, and local can drop a second copy of a job. Netlify has no idempotency key, so a job sent again can run twice there.
- A second send with the same `idempotencyKey` and queue returns the `outboxId` of the first job, with `status: 'duplicate'`, and saves nothing.
- The key stays taken while its outbox row exists: until the job is sent, and then for 7 days. A send with `transaction` takes `dedupeFor` with the same checks as a send without one, such as `QUEUE_DEDUPE_NEEDS_KEY`. The outbox then holds the key for that window, also when it is longer than 7 days, and frees it when the window ends, even when it is shorter than 7 days. It passes the rest of the window to the driver. `stage()` rejects `dedupeFor` with `QUEUE_OPERATION_UNSUPPORTED`.
- The outbox accepts only JSON values. Payloads that would change when stored as JSON and the Cloudflare `bytes` and `v8` content types return `QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED` before the outbox saves the job.
- The sweep runs after an outbox send, at most once a minute in each process. An app that sends few jobs can also run it from a Schedule:

```ts [server/schedules/queue-outbox.ts]
import { defineSchedule } from 'vite-hub/schedule'
import { useQueueOutbox } from 'vite-hub/queue'

export default defineSchedule({
  cron: '*/5 * * * *',
  async run() {
    const [error] = await useQueueOutbox().sweep()
    if (error) throw error
  },
})
```

`useQueueOutbox().list({ queue, state })` and `vitehub queue outbox list` show the jobs: `pending`, `failed` with their last error, and `sent`. The sweep deletes sent jobs after 7 days, or after their `dedupeFor` window when that ends later. Without a Default Database, the outbox calls return `QUEUE_OUTBOX_UNAVAILABLE`.

Cloudflare D1 has no `db.transaction()`. Its atomic unit is `db.batch()`. Put the statement from `useQueue(name).stage()` in the batch:

```ts [server/api/orders.post.ts] fragment
const [error, staged] = await useQueue('send-receipt').stage({ orderId })
if (error) throw error
await db.batch([db.insert(schema.orders).values({ id: orderId, status: 'paid' }), staged.statement])
```

The job is sent after the batch commits. `stage()` takes the options of `defer()` except `dedupeFor`, subject to the same JSON limits as transactional `send()`. Its `outboxId` is provisional: if a row already has the same queue and idempotency key at commit, the existing row keeps its ID. `sendBatch()` and `defer()` reject `transaction` on every driver. `defer()` sends after the response, when the transaction has ended.

## Hold a key for a window

`idempotencyKey` on its own holds the key only for as long as the driver does by default. Add `dedupeFor` to choose the window, so one job runs for a key even after it has finished:

```ts [server/queues/capture.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ host: string }>({
  run: async ({ payload }) => {
    console.log(`Capturing ${payload.host}`)
  },
})
```

```ts [server/utils/capture.ts]
import { useQueue } from 'vite-hub/queue'

export async function enqueueCapture(host: string) {
  const [error, result] = await useQueue('capture').send({ host }, {
    idempotencyKey: `capture:${host}`,
    dedupeFor: '24h',
  })
  if (error) throw error
  return result
}
```

A repeat send in the window adds no job. Local, Postgres and Cloudflare return `status: 'duplicate'`. Local and Postgres also return the first job's message ID, and Cloudflare returns none. Vercel dedupes on its side and returns `status: 'accepted'`. After the window, the driver uses its usual rules for `idempotencyKey`. If `idempotencyKey` is missing or empty, `dedupeFor` returns [`QUEUE_DEDUPE_NEEDS_KEY`](/docs/queue/diagnostics/queue_dedupe_needs_key). Netlify rejects it with `QUEUE_OPERATION_UNSUPPORTED`.

| Driver | How the window works |
| --- | --- |
| Local | ViteHub saves the key in `.vitehub/data/queue` for the window. It holds after the job has run, and after a restart. Without `dedupeFor`, the key holds only while the job is pending or running. |
| Postgres | ViteHub saves the key in the `vitehub_queue_jobs_dedupe` table for the window. It holds after the job has run, and across servers. Without `dedupeFor`, the key holds only while the job is pending or running. |
| Cloudflare | ViteHub saves the key in the Default Database for the window. The default is 24 hours. A key from a failed send is free. |
| Vercel | Vercel holds the key for the `retention` of the job, up to 24 hours. When you set `dedupeFor` and omit `retention`, ViteHub requests 24 hours. A `dedupeFor` longer than the provider's window returns [`QUEUE_DEDUPE_WINDOW_TOO_LONG`](/docs/queue/diagnostics/queue_dedupe_window_too_long). A shorter one does not shorten the provider's window. |

Use the `postgres` driver, or Cloudflare with a Default Database, for a window longer than 24 hours on a production host.

## Runtime helpers

### `useQueue(name)`

Returns the handle of a queue at once. It has every Queue operation and the facts about the driver.

```ts [examples/use-queue.ts]
import { useQueue } from 'vite-hub/queue'

const queue = useQueue('welcome-email')
const [error] = await queue.send({ email: 'ava@example.com' })
if (error) throw error
```

| Member | Use |
| --- | --- |
| `send(payload, options?)` | Send one job. Returns `[error, result]`. |
| `sendBatch(items, options?)` | Send many jobs in one call. Returns `[error, { sent, errors }]`. |
| `defer(payload, options?)` | Send one job after the response. Returns `void`. |
| `stats()` | Count the pending, running and dead jobs of the queue. Returns `[error, { dead, pending, running }]`. |
| `capabilities` | The options that the active driver supports, with a reason for each one it does not. |
| `driver` | The active driver: `cloudflare`, `netlify`, `vercel`, `postgres`, or `local`. |
| `name` | The queue name. |

Read `driver` on the Queue handle, not on the result of `send()`, `sendBatch()`, or `stats()`.

`send()` and `sendBatch()` load the driver on the first call. Config errors, such as an unknown queue name, reject that call. You can create the handle at module scope, but send and read `driver` or `capabilities` only after the server starts, such as in a request handler. Before that, they throw [`QUEUE_RUNTIME_NOT_INSTALLED`](/docs/queue/limits-and-errors#queue_runtime_not_installed).

For a name from outside input, check it against your own list before you call `useQueue()`. At runtime, an unknown name throws `QUEUE_DEFINITION_NOT_FOUND`. ViteHub does not check the payload shape. Validate outside data yourself.

### `useQueue(name).send(payload, options?)`

Sends one job and returns `[error, result]`.

```ts [examples/send-queue.ts]
import { useQueue } from 'vite-hub/queue'

const [error, result] = await useQueue('welcome-email').send({ email: 'ava@example.com' }, { delay: '1m' })
if (error) {
  error.code // 'QUEUE_DELAY_TOO_LONG' | 'QUEUE_OPERATION_UNSUPPORTED' | 'QUEUE_PROVIDER_FAILED' | 'QUEUE_PROVIDER_INVALID_RESPONSE' | 'QUEUE_TRANSACTION_DATABASE_MISMATCH' | 'RUNTIME_DURATION_INVALID'
}
```

Returns a `Promise<Result<QueueSendResult, QueueErrorCode>>`, with `Result` from `vite-hub/runtime`. The success value:

```ts [examples/queue-send-result.ts]
type QueueSendResult = {
  messageId?: string
  outboxId?: string
  status: 'queued' | 'duplicate' | 'accepted'
}
```

Config errors, such as an unknown queue name or a missing Cloudflare binding, throw. See [Queue limits and errors](/docs/queue/limits-and-errors).

#### Send receipt

`status` tells what the send did:

| `status` | Meaning | Drivers |
| --- | --- | --- |
| `'queued'` | The driver stored a new job, or the Default Database stored an outbox entry for dispatch after commit. | Every driver. For direct Vercel sends, only without `idempotencyKey`. |
| `'duplicate'` | A job holds the same `idempotencyKey`, or `dedupeFor` still holds it. The send stored nothing. | Local, postgres, and Cloudflare with a Default Database. |
| `'accepted'` | The provider took the send and dedupes it on its side. ViteHub cannot tell a new job from a duplicate. | Vercel, for a send with `idempotencyKey`. |

Refund a budget that you spent before the send only on `'duplicate'`. On `'accepted'`, the job may be new. ViteHub does not take a message id from the caller: an `id` option returns `QUEUE_OPERATION_UNSUPPORTED`. Use `idempotencyKey` to deduplicate sends. When `messageId` is set, the handler gets the same value as `id`. The local and postgres drivers return the id of the stored job, also on `'duplicate'`. Vercel returns its message id, or `undefined` when it accepts the job for later processing. Cloudflare returns the id that ViteHub put in the message. It omits `messageId` for `text` and `bytes` messages and on `'duplicate'`.

### `useQueue(name).sendBatch(items, options?)`

Sends many jobs in one call. Each item is `{ payload, ...options }`. `sendBatch()` takes no `transaction`. Call `send()` for each job inside the transaction.

```ts [examples/send-batch.ts]
import { useQueue } from 'vite-hub/queue'

const [error, result] = await useQueue('welcome-email').sendBatch([
  { payload: { email: 'ava@example.com' } },
  { payload: { email: 'ada@example.com' }, delay: '1m' },
])
if (error) throw error
for (const failed of result.errors) console.error(failed.index, failed.code, failed.message)
```

The result is `{ sent, errors }`, as in Workflow `startBatch()`. Each `sent` entry has a status from the table above, its `index` in `items`, and its `messageId` when available. On Vercel, a successful item with an `idempotencyKey` returns `'accepted'`, even on a retry. `errors` has one entry for each job that failed, with its `code`, `index`, `message` and `retryable`. `retryable` is `true` when a second send of that job can work, as on a [send error](/docs/queue/limits-and-errors). An invalid payload or option fails only that job, as does a per-job rejection on Vercel. The other jobs are sent. Invalid call options return `[error, undefined]` and send nothing. A batch takes neither `region` nor `transaction`; use `send()` to set either option. Set `idempotencyKey` only on individual batch items on drivers that support it. Netlify sends the jobs one at a time and stops at the first provider failure with `[error, undefined]`.

For Vercel batch retries, give each job the same `idempotencyKey` from the first attempt. Without one, each call makes a new key, so retries are not deduplicated, also after a request failure.

### `useQueue(name).defer(payload, options?)`

Sends the job after the response and returns `void`.

```ts [examples/defer-queue.ts]
import { useQueue } from 'vite-hub/queue'

useQueue('welcome-email').defer({ email: 'ava@example.com' })
```

Use it when the response must not wait for the driver. A return does not mean the driver accepted the job. ViteHub logs send failures and passes them to the queue's `onDispatchError`, if set. Its options are `QueueDeferOptions`, which has no `transaction`. Call `send()` to send in a transaction.

### `useQueue(name).capabilities`

Tells you which enqueue options the active driver supports. Each `false` flag has a reason, which the error and `vitehub inspect capabilities` show.

```ts [examples/queue-capabilities.ts]
import { useQueue } from 'vite-hub/queue'

const queue = useQueue('welcome-email')
const options = queue.capabilities.idempotency ? { idempotencyKey: 'welcome:ava' } : {}
const [error] = await queue.send({ email: 'ava@example.com' }, options)
if (error) throw error
```

The [hosts page](/docs/queue/hosts#capabilities) lists every flag for every driver, and a test checks it. The flags that change a call:

| Flag | Option | Cloudflare | Vercel | Postgres | Local |
| --- | --- | --- | --- | --- | --- |
| `contentType` | `contentType` | Yes | No | No | No |
| `delay.max` | `delay` | `'24h'` | `'7d'` | `false`, no limit | `false`, no limit |
| `idempotency` | `idempotencyKey`, `dedupeFor` | Yes, with a Default Database | Yes | Yes | Yes |
| `region` | `region` | No | Yes | No | No |
| `retention` | `retention` | No | Yes | No | No |
| `transaction` | `transaction` | With a Default Database | With a Default Database | Yes | With a Default Database |
| `jobs` | `useQueue(name).jobs` | No | No | Yes | Yes |
| `stats` | `useQueue(name).stats()` | No | No | Yes | Yes |

An option whose flag is `false` returns `QUEUE_OPERATION_UNSUPPORTED`, with `operation`, `driver`, and `reason` in `error.data`. ViteHub sends nothing. A `delay` above `delay.max` returns `QUEUE_DELAY_TOO_LONG` and sends nothing.

### `useQueue(name).jobs`

Reads and changes the stored jobs of one queue. Each call returns `[error, data]`. `enqueuedAt`, `availableAt`, `expiresAt` and `failedAt` of a stored job are `Date` values. Over JSON, such as in the CLI with `--json`, they are ISO strings.

```ts [examples/queue-jobs.ts]
import { useQueue } from 'vite-hub/queue'

const queue = useQueue('welcome-email')
const [error, page] = await queue.jobs.list({ state: 'dead', limit: 20 })
if (error) throw error
for (const job of page.items) await queue.jobs.retry(job.id)
```

| Call | Returns |
| --- | --- |
| `list({ state?, cursor?, limit? })` | `{ items, cursor }`. Pass `cursor` to read the next page. It is `null` on the last page. |
| `get(id)` | The job with its payload and last error, or `QUEUE_JOB_NOT_FOUND`. |
| `retry(id)` | Runs a pending or dead job now. |
| `clear({ state? })` | `{ cleared }`, the number of jobs that it deleted. |

The postgres and local drivers keep the jobs, so `jobs` works there and in `vite dev`. Cloudflare and Vercel do not let ViteHub read the jobs of a queue. There, each call returns `QUEUE_OPERATION_UNSUPPORTED`. Read the jobs in the dashboard of the host.

### Host types

The types of the Cloudflare and Vercel clients, such as `CloudflareQueueMessageBatch` and `VercelQueueSendResult`, come from `vite-hub/queue/cloudflare`, `vite-hub/queue/netlify` and `vite-hub/queue/vercel`.

```ts [examples/host-types.ts]
import type { CloudflareQueueMessageBatch } from 'vite-hub/queue/cloudflare'
import type { VercelQueueCallbackOptions } from 'vite-hub/queue/vercel'
```

## Definition-owned dispatch types

The Vite plugin writes `.vitehub/queue.d.ts`. The `vite-hub/tsconfig` setup in [Installation](/docs/getting-started/installation) loads it. With your own TypeScript config, include this file. Nuxt adds it for you. Names and payloads then come from your queue files:

```ts [examples/typed-dispatch.ts]
import { useQueue } from 'vite-hub/queue'

const [error] = await useQueue('welcome-email').send({ email: 'ada@example.com' }, { delay: '1m' })
if (error) throw error
const queue = useQueue('welcome-email')
const [sendError] = await queue.send({ email: 'ada@example.com' })
if (sendError) throw sendError
```

`QueueRegistry` is the generated map of queues. `QueuePayload<'welcome-email'>` gets a payload type. The lookup also works with a generic name. `QueuePayload<'detect' | 'capture'>` is the union of those Queues' payload types. A missing name or wrong payload is a type error. Run Vite or Nuxt prepare after you add a queue. For a standalone TypeScript host, extend `QueueRegistry` with `typeof import('./welcome.queue').default`.

When the name can refer to more than one queue, `send()`, `defer()`, `stage()`, and each item in `sendBatch()` require a payload that fits every possible queue. Check the handle's `name` before you send a payload for just one queue.

`useQueue(topic)` binds to one runtime name. You can also narrow `topic` before you call `useQueue(topic)`. A Queue with a `schema` validates its payload at runtime.

::note
The payload and the options are separate arguments: `useQueue(name).send(payload, options)` and `client.send(payload, options)`. An object such as `{ payload, delay }` in the payload argument is sent whole as the payload.
::
