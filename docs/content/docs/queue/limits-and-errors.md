---
title: Queue limits and errors
description: Handle Queue errors by code, repair Queue configuration errors, and check delivery guarantees before production.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Handle Queue errors

`sendQueue()`, `dynamicQueue.send()`, `send()`, and `sendBatch()` return `[error, result]`. An `error` has:

- `code`: the failure name
- `why`: what went wrong
- `fix`: what to do
- `docs`: a link to the code in [Queue diagnostics](/docs/queue/diagnostics)
- `cause`: the provider error

```ts [server/queues/welcome-email.ts]
import { defineQueue } from 'vite-hub/queue'

export default defineQueue<{ email: string }>({
  handler: async ({ payload }) => {
    console.log(`Welcome ${payload.email}`)
  },
})
```

```ts [server/api/signup.post.ts]
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { sendQueue } from 'vite-hub/queue'

export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, v.parser(v.object({ email: v.string() })))
  const [error, result] = await sendQueue('welcome-email', { email: body.email })
  if (error) {
    console.error(error.code, error.why, error.cause)
    throw error
  }
  return result
})
```

`error.code` is typed as the codes that the method can return. `sendQueue()` can return `QUEUE_PROVIDER_FAILED`, `QUEUE_PROVIDER_INVALID_RESPONSE`, [`QUEUE_TRANSACTION_DATABASE_MISMATCH`](/docs/queue/diagnostics/queue_transaction_database_mismatch), `QUEUE_UNSUPPORTED_OPTION`, or [`RUNTIME_DURATION_INVALID`](/docs/runtime/diagnostics/runtime_duration_invalid). A Cloudflare `send()` never returns `QUEUE_PROVIDER_INVALID_RESPONSE`, and only the postgres provider returns `QUEUE_TRANSACTION_DATABASE_MISMATCH`.

An invalid `delay` or an invalid value for supported `retention` returns `RUNTIME_DURATION_INVALID`. If the provider does not support `retention`, it returns `QUEUE_UNSUPPORTED_OPTION` instead. See [Queue enqueue options](/docs/queue/server-api#queue-enqueue-options) for accepted values.

`JSON.stringify(error)` keeps only `name`, `code`, `why`, `fix`, and `docs`. It drops `cause` and `stack`, because provider errors can hold credentials or private data. Log `cause` only on the server.

Config errors throw instead, such as an unknown queue name or a missing Cloudflare binding. The code or the deployment must change, so a retry cannot help. `createQueueClient()` also throws them, because it only prepares a client. A client from `useQueue()` throws them from its first `send()` or `sendBatch()`. `deferQueue()` returns nothing: it logs a failure and passes it to `onDispatchError`.

| Code | Returned by | Thrown |
| --- | --- | --- |
| `QUEUE_PROVIDER_FAILED` | Every send method, also when the client cannot start | |
| `QUEUE_PROVIDER_INVALID_RESPONSE` | Vercel `send()`, `sendQueue()` | |
| `QUEUE_UNSUPPORTED_OPTION` | Every send method | |
| `QUEUE_BINDING_NOT_FOUND`, `QUEUE_DEFINITION_LOAD_FAILED`, `QUEUE_DEFINITION_NOT_FOUND`, `QUEUE_DISABLED`, `QUEUE_INVALID_BINDING`, `QUEUE_LOCAL_MODE_MISMATCH`, `QUEUE_MISSING_QUEUE`, `QUEUE_MISSING_REGION`, `QUEUE_MISSING_TOPIC`, `QUEUE_POSTGRES_CLOSING`, `QUEUE_POSTGRES_INVALID_URL`, `QUEUE_POSTGRES_MISSING_CONNECTION`, `QUEUE_DRIVER_MISMATCH`, `QUEUE_RUNTIME_NOT_INSTALLED`, `QUEUE_VERCEL_SDK_INVALID`, `QUEUE_VERCEL_SDK_UNAVAILABLE` | | When an operation starts |
| `QUEUE_BINDING_CONFLICT`, `QUEUE_CRYPTO_UNAVAILABLE`, `QUEUE_DEFINITIONS_CHANGED`, `QUEUE_INVALID_CONFIG`, `QUEUE_INVALID_DEFINITION`, `QUEUE_INVALID_NAME`, `QUEUE_INVALID_DRIVER`, `QUEUE_MISSING_DRIVER`, `QUEUE_NAME_COLLISION`, `QUEUE_PLUGIN_INCOMPATIBLE`, `QUEUE_PROVISION_FAILED` | | At define time, at Vite config, or at build |

### Errors in a Queue handler

When a handler throws, ViteHub logs the error and the provider retries, except for Queue errors that a retry cannot fix. Cloudflare acknowledges those errors except `QUEUE_RETRY_EXHAUSTED`, which it can route to a configured dead-letter queue. Vercel acknowledges them when `callbackOptions.retry` returns `undefined`. The local provider keeps them as dead jobs. `QUEUE_CLAIM_LOST`, `QUEUE_JOB_TIMEOUT`, `QUEUE_PROVIDER_FAILED`, and `QUEUE_PROVIDER_INVALID_RESPONSE` are retryable Queue errors. On Cloudflare or Vercel, `onError` or `callbackOptions.retry` can pick another action. The local provider does not call them. See [Local delivery](#local-delivery).

Throw `ViteHubError` from `vite-hub/runtime` to give a failure a stable code. The code does not change the retry policy.

```ts fragment
new ViteHubError('WELCOME_EMAIL_REJECTED', 'Welcome email was rejected.', {
  cause,
  details: { campaign: 'welcome' },
})
```

## Runtime errors

### QUEUE_NETLIFY_SEND_REFUSED

Netlify did not accept the Async Workloads event, so ViteHub sent nothing. The usual cause is that the Async Workloads extension is off for the team or the site. Turn it on in the Netlify UI, then deploy again. See [Run on Netlify](/docs/queue/hosts#run-on-netlify).

### QUEUE_PROVIDER_FAILED

::copy-prompt
Use `error.why` and `error.cause` to identify why the Queue provider rejected this app's operation, then fix that issue before retrying. Follow https://vitehub.dev/docs/queue/limits-and-errors#queue_provider_failed
::

The provider rejected a send, a batch send, or a client start. `error.why` names the provider and operation, and `error.cause` holds the provider error. A retry can help once the provider is back. On Vercel, pass `idempotencyKey` so a retry does not send the job twice.

### QUEUE_PROVIDER_INVALID_RESPONSE

A Vercel response with `messageId: null` means the job is accepted for later processing, and `result.messageId` is `undefined`. A missing or invalid `messageId` is this error. The job may be in the queue, so do not send it again without an `idempotencyKey`. Check your `@vercel/queue` version.

### QUEUE_UNSUPPORTED_OPTION

The provider does not support an option. Cloudflare rejects `idempotencyKey`, `region`, `retention`, and `transaction`. Vercel rejects `contentType` and `transaction`. Netlify rejects `contentType`, `idempotencyKey`, `region`, `retention`, and `transaction`. The local provider rejects `contentType`, `region`, `retention`, and `transaction`. `sendBatch()` and `deferQueue()` reject `transaction` on every provider; deferred sends pass the error to `onDispatchError`. Every provider rejects `delaySeconds` and `retentionSeconds`, which are now `delay` and `retention`. See [Queue Enqueue options](/docs/queue/server-api#queue-enqueue-options).

## Configuration errors

### QUEUE_BINDING_NOT_FOUND

The Cloudflare client has no binding, or the request env lacks the generated binding. `error.why` names the binding when it is a valid identifier. Run the Worker that `vite build` writes, with `wrangler dev` or a deployment, so its config has the binding. A custom Worker config must keep it. Dev servers use the local provider and need no binding, but a direct Cloudflare client from `createQueueClient()` still needs one.

### QUEUE_DEFINITION_LOAD_FAILED

A queue file threw when it loaded. `error.cause` holds the import error.

### QUEUE_DEFINITION_NOT_FOUND

No queue has this name, or a Cloudflare queue maps to no Queue Definition. `error.why` names the queue only when the name is a safe identifier. The generated server output loads the queues, so a script outside it, or an app built without Queue, finds none. In Vitest, with `queue: false`, `sendQueue()` reports [`QUEUE_DISABLED`](#queue_disabled) instead.

### QUEUE_DISABLED

The Queue config that this runtime installed is `false`. The generated Vitest setup installs `false` when `queue` is `false`. A dev or built server registers no Queue runtime in these cases, so Queue calls throw [`QUEUE_DEFINITION_NOT_FOUND`](#queue_definition_not_found) there.

### QUEUE_INVALID_BINDING

The Cloudflare binding lacks `send()` and `sendBatch()`. Pass a Queue producer binding.

### QUEUE_LOCAL_MODE_MISMATCH

A process has one local engine per folder. Clients that ask for different dev error display modes cannot share it. Direct clients from `createQueueClient()` always hide plain handler errors. Use `useQueue()` to share the dev runtime, or give the direct client its own `base` folder.

### QUEUE_MISSING_EVENT

A direct Netlify client from `createQueueClient({ driver: 'netlify' })` needs `event`, the Async Workloads event name. `useQueue()` sets it for you.

### QUEUE_MISSING_QUEUE

A direct local client from `createQueueClient({ driver: 'local' })` needs `queue`, the name of the queue that runs the jobs. `useQueue()` sets it for you.

### QUEUE_MISSING_REGION

Your `@vercel/queue` needs a region. ViteHub reads `queue.region`, then `QUEUE_REGION`, then `VERCEL_REGION`, then the current Vercel request. Set one.

### QUEUE_MISSING_TOPIC

A direct Vercel client from `createQueueClient()` needs a `topic`. `useQueue()` sets it for you.

### QUEUE_NETLIFY_SDK_UNAVAILABLE

`@netlify/async-workloads` cannot be loaded. Queue lists it as an optional peer, so a Netlify app installs it. Add it to the app dependencies. Read `error.cause` for the import error.

### QUEUE_POSTGRES_CLOSING

The Postgres Queue runtime is shutting down. It rejects new sends and connection changes while it drains running jobs and closes its pools. Send jobs before shutdown starts, or use another running instance.

### QUEUE_POSTGRES_INVALID_URL

`QUEUE_POSTGRES_URL` is set, and its value is not a `postgres://` or `postgresql://` URL. Set it to the Postgres URL of the jobs, or remove it to use the Default Database's connection.

### QUEUE_POSTGRES_MISSING_CONNECTION

The postgres provider has no connection. It uses the Default Database's connection when the build found it on Postgres, and `QUEUE_POSTGRES_URL` otherwise. Add a Default Database with `dialect: 'postgresql'` and build again, or set `QUEUE_POSTGRES_URL` on the server.

### QUEUE_DRIVER_MISMATCH

The generated runtime got another driver. Set `queue.driver` to match the deployment host, and build again.

### QUEUE_RUNTIME_NOT_INSTALLED

The Queue runtime is not installed yet. The generated server plugin installs it when the server starts. A client from `useQueue()` can exist before that, but its `provider`, `send()` and `sendBatch()` throw this error until then. Use them inside a request handler or a hook, not at the top level of a module or a Nitro plugin. If the error stays, set `queue` in `vitehub()`. Then build and run the built server.

### QUEUE_VERCEL_SDK_INVALID

`@vercel/queue`, or the `client` you passed, lacks `send()` and `handleCallback()`. Install a supported `@vercel/queue` version.

### QUEUE_VERCEL_SDK_UNAVAILABLE

`@vercel/queue` or `@vercel/functions` cannot be loaded. Queue lists both as optional peers, so a Vercel app installs them. Add them to the app dependencies. Read `error.cause` for the import error.

## Definition and build errors

### QUEUE_BINDING_CONFLICT

A custom `queue.binding` works with one queue only. Remove it, so each queue gets its own binding.

### QUEUE_CRYPTO_UNAVAILABLE

A long queue name gets a hashed Cloudflare name, and the hash needs `node:crypto`. Turn on the `nodejs_compat` flag, or use a shorter name.

### QUEUE_DEFINITIONS_CHANGED

Queue files changed after Vite resolved the config. Generate them before that.

### QUEUE_INVALID_CONFIG

In `vitehub()`, set `queue: true` for the default driver, `queue: { driver: 'cloudflare' }` to choose a driver, or `queue: false` to turn Queue off.

### QUEUE_INVALID_DEFINITION

`defineQueue()` did not receive one object with a `handler` function, or the object has an option that Queue does not know. The former `defineQueue(handler, options)` form fails with this code too. Move it to `defineQueue({ handler, ...options })`.

### QUEUE_INVALID_NAME

The generated Cloudflare queue name has characters that Cloudflare rejects. Use only letters, numbers, and dashes in `queue.namePrefix`.

### QUEUE_INVALID_DRIVER

`queue.driver` is not `cloudflare`, `local`, `netlify`, `postgres`, or `vercel`.

### QUEUE_MISSING_DRIVER

The Queue runtime got a hosting value that maps to no driver. `vitehub()` stops before this on Deno, also with `queue.driver`, because Deno has no Queue. Set `queue.driver`, use the Cloudflare, Netlify, Vercel, or Node host, or set `queue: false`.

### QUEUE_NAME_COLLISION

Two queues get the same Cloudflare queue name or Vercel route. Rename one file.

### QUEUE_NETLIFY_FUNCTIONS_DIRECTORY_TAKEN

The site has its own Netlify functions directory: `netlify/functions`, `netlify-automatic-functions`, or a `functions` setting in `netlify.toml`. Netlify builds only one functions directory, so it would not build the Queue workloads. Move those functions to server routes, or set `queue: false`.

### QUEUE_PLUGIN_INCOMPATIBLE

`vitehub({ queue })` does not expose the Queue Nitro config, because the app has two versions of `@vite-hub/queue`. Install one.

### QUEUE_PROVISION_FAILED

`vitehub provision run` got a queue list from Cloudflare that it cannot use. Run it with `--dry-run`, and check the Cloudflare token's permissions.

## Local delivery

The local driver is the Node host's driver when the app has no Postgres Database. It runs in the server process, so it works with `node .output/server/index.mjs`, in Docker, in `vite dev`, and in a StackBlitz WebContainer. Cloudflare, Vercel, and postgres apps also use it in `vite dev`, with the [Dev delivery](#dev-delivery) rules.

- `sendQueue()` writes the job to a file in `.vitehub/data/queue` and returns. The server then runs the queue.
- A failed job runs again after the `retries` delay of its Queue Definition: 10, 20, then 40 seconds by default. After `retries.limit` retries (3 by default, so 4 attempts), or a Queue error that a retry cannot fix, it becomes a dead job. A dead job stays in its file with the last error. The provider keeps the 100 newest dead jobs per queue and deletes older ones. `vitehub queue list` counts them and shows the limit as `deadLimit`. `vitehub queue jobs retry <message-id>` runs a dead job again, `vitehub queue jobs retry --queue <name> --state dead` retries eligible dead jobs in one queue, and `vitehub queue jobs clear --state dead` removes them.
- The attempt count is saved before the handler runs. If the process stops during a handler, the job runs again after restart with the next attempt number. If it stopped during the last attempt, the job becomes dead, so a handler that crashes the process cannot run on every restart. A job runs at most `retries.limit + 1` times, also when the process stops. A retry of a dead job starts a new count.
- Delivery is at least once. A successful handler can run again after a restart if the process stops before it saves completion, or if deleting the job and saving its state both fail. Make side effects safe to repeat.
- `delay` survives a restart. `idempotencyKey` returns the message ID of a pending or running job with the same key, also for two sends at once. A dead job frees its key, so a new send with it runs. While that new job is pending or running, a retry of the dead job fails with [`QUEUE_JOB_DUPLICATE`](/docs/queue/diagnostics/queue_job_duplicate).
- `sendBatch()` stores all jobs or none. If one file fails, it returns `QUEUE_PROVIDER_FAILED` and removes the batch's other files, so a retry does not store jobs twice.
- `concurrency` limits how many jobs of one queue run at once in the server process. The default is 1. The local provider does not call `onError` or `callbackOptions`.
- Jobs survive a restart on the same host and disk. A temporary container filesystem loses them, and other hosts cannot see them. In Docker, mount `.vitehub/data` as a volume.

> [!WARNING]
> Run one server process per folder. The provider has no lock between processes, so two processes on one folder can run the same job at once. For more than one server, use the [postgres provider](#postgres-delivery), Cloudflare, or Vercel.

## Postgres delivery

The postgres provider keeps jobs in the `vitehub_queue_jobs` table of a Postgres database, and every server process of the app runs them. It uses the Default Database's connection, so it reads the same variable or URL as the Database. When the Database sets `driver: 'node-postgres'`, it opens its own postgres.js client on the connection URL of the Database. A node-postgres Database that reads only the PG* variables needs `QUEUE_POSTGRES_URL`. `QUEUE_POSTGRES_URL` on the server overrides the connection. Retries, dead jobs, `delay`, `idempotencyKey`, `sendBatch()`, and `concurrency` follow [Local delivery](#local-delivery), with these differences:

- The first server to start creates the table and its indexes under a transaction lock, so servers that start at once do not race.
- A worker claims due jobs with `FOR UPDATE SKIP LOCKED`, so instances cannot take a job while its claim is held. A send wakes all workers at once with `NOTIFY`. Without one, a worker checks for due jobs every second.
- A claim holds a job for 30 seconds. The worker tries to renew it every 10 seconds. If the claim expires, another worker can run the next attempt while the previous handler is still running. The previous worker can no longer delete, retry, or mark the job dead. The job still has at most `retries.limit + 1` attempts. When a renewal finds that the claim is lost, the previous worker skips the handler if it has not started. If the handler is still running, the worker aborts `job.signal` with [`QUEUE_CLAIM_LOST`](/docs/queue/diagnostics/queue_claim_lost) and fails the attempt. This drops staged writes such as Workspace writes.
- Before a renewal detects the loss, a handler can still start on a job that another worker marked dead. If the attempt succeeds before the worker detects the loss, its staged writes can still commit. Pass `job.signal` to your calls, and make side effects safe to repeat.
- `concurrency` applies per process. With three instances and the default of 1, three jobs of one queue can run at once. On Cloudflare and Vercel, it applies to the whole deployment.
- `QUEUE_WORKERS=false` on a server process stops it from running jobs. It still sends them, and the other processes run them. The startup log and `vitehub queue list` show `workers: false`.
- When Nitro closes, for example on `SIGTERM`, workers stop taking jobs and wait up to 10 seconds for running jobs. A job that does not end in time runs again on another instance when its claim ends.
- Completed jobs are deleted. Dead jobs stay in the table, with no limit, until you retry or clear them. `vitehub queue jobs clear --state dead` deletes them. `vitehub queue jobs list` shows the newest 1,000 jobs, and prints `Next page: --cursor <cursor>` when more exist. Pass the cursor and keep any `--queue` and `--state` filters unchanged for the next page. Use `--limit` for a smaller page. `vitehub queue jobs retry --queue <name> --state dead` runs the eligible dead jobs of a queue, also those that the list does not show, and reports the jobs that it skips.
- `sendQueue(name, payload, { transaction: tx })` saves the job in your Drizzle transaction, so a rollback removes it. See [Postgres options](/docs/queue/server-api#postgres-options).
- Delivery is at least once. Make side effects safe to repeat.

The provider does not add indexes to an existing table at startup. To speed up job listings on a table created by an earlier version, run this once, outside a transaction:

```sql
create index concurrently if not exists vitehub_queue_jobs_listing
  on vitehub_queue_jobs (created_at desc, id desc);
```

## Dev delivery

In `vite dev` and `nuxt dev`, every app runs its jobs in the dev server with the local provider, for any build provider. Jobs go to the project's `.vitehub/data/queue`, with the limits of the build's provider. Retries follow `retries` of the Queue Definition, as on every host. The build output does not change.

| Rule | Cloudflare | Netlify | Vercel | Local and postgres |
| --- | --- | --- | --- | --- |
| Largest `delay` | `'24h'` (86400 seconds) | `'365d'` | `'7d'` (604800 seconds) | No limit |
| Retention | None | None | `retention` from `'1m'` to `'7d'`, default `'1d'` | None |
| Largest payload | 128 KB of JSON | No limit | 100 MB of JSON | No limit |
| Largest `sendBatch()` | 100 jobs, 256 KB | No limit | 100 jobs | No limit |
| Rejected options | `idempotencyKey`, `region`, `retention`, `transaction` | `contentType`, `idempotencyKey`, `region`, `retention`, `transaction` | `contentType`, `transaction` | `contentType`, `region`, `retention`, and `transaction` on local |

The rules come from the [Cloudflare Queues limits](https://developers.cloudflare.com/queues/platform/limits/), [Cloudflare batching and retries](https://developers.cloudflare.com/queues/configuration/batching-retries/), the [Vercel Queues concepts](https://vercel.com/docs/queues/concepts), and the [Vercel Queues limits](https://vercel.com/docs/queues/pricing#limits). A broken limit fails the send with [`QUEUE_PROVIDER_FAILED`](#queue_provider_failed), and `error.cause` names the limit. A rejected option fails with [`QUEUE_UNSUPPORTED_OPTION`](#queue_unsupported_option) and names the build's provider, as on the host.

Dev differs from the host:

- It runs jobs one by one, up to `concurrency` per queue. It has no Cloudflare batches, `max_batch_size`, or `max_batch_timeout`.
- It does not call `onError` or `callbackOptions`. A failed handler retries by the rules above. A [Queue error that a retry cannot fix](#errors-in-a-queue-handler) makes the job dead at once.
- It keeps dead jobs for you to inspect and rerun. Cloudflare deletes them or moves them to a dead-letter queue. Vercel deletes a job when it expires.
- The handler gets a JSON copy of the payload. Cloudflare `contentType: 'v8'` can send values that JSON cannot, such as a `Map`. Dev measures size as JSON, not in the provider encoding.
- `idempotencyKey` deduplicates only while a job is pending or running. Vercel does it for the retention time, up to 24 hours.
- A client from `useQueue()` sends to the local provider, so `client.provider` is `'local'`.

`vitehub queue jobs list|get|retry|clear` and the Console read stored jobs through the `queue.jobs-*` operations. In `vite dev`, a plain `Error` from a handler reports its message and stack, and `jobs get` prints both. A production server reports `Queue Delivery failed.`, because a message can hold private data. Throw a `ViteHubError` to keep a code and message there. A production local server that reopens jobs stored by `vite dev` hides their stored errors that have no code. Queue errors and `ViteHubError` keep their code and message.

On Cloudflare, Netlify, and Vercel, the job commands fail with `QUEUE_JOBS_UNAVAILABLE`, because those providers do not let the app read the queue. An unknown message ID fails with `QUEUE_JOB_NOT_FOUND`. A `--cursor` that `jobs list` did not return fails with `QUEUE_JOBS_CURSOR_INVALID`. `retry` on a running job fails with `QUEUE_JOB_RUNNING`.

## Production checks

- A successful `sendQueue()` means the provider accepted the job. Track results in your own storage, or use [Workflows](/docs/workflows) when the caller needs run status.
- A job can arrive more than once. Make handlers safe to rerun after a partial side effect.
- Cloudflare needs a deployed binding and an existing queue. With account credentials, `vitehub provision run --host cloudflare` can create the queues. See [Provisioning](/docs/development/provisioning).
- The local provider keeps jobs on one host. See [Local delivery](#local-delivery).
- Netlify needs the Async Workloads extension on the site, which a person turns on. See [Run on Netlify](/docs/queue/hosts#run-on-netlify).
- Vercel needs the generated topic, the `@vercel/queue` runtime, and a region if your SDK version needs one.
