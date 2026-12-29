---
title: Queue
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Run jobs in the background on Node, Cloudflare, Vercel, or Netlify without making your route wait for them to finish.
navigation.order: 1
icon: i-lucide-list-ordered
---

::product-hero{install="vitehub add queue" headline="Run slow jobs in the background." tagline="Define a queue in `server/queues` and call `useQueue(name).send()` from `vite-hub/queue`."}
  :landing-demo{name="queue"}
::

## How it works

::how-it-works
### [Send the job](/docs/queue/server-api#queue-enqueue-options)

The route replies when the queue accepts the job.

```ts [server/api/signup.post.ts] {1} fragment
const [error, result] = await useQueue('welcome-email').send({ email })
if (error) throw error
return result
```

```json
{ "status": "queued", "messageId": "…" }
```

### [Throw to retry](/docs/queue/server-api#retry-a-failed-job)

The file name is the queue name. A handler that throws runs again later.

```ts [server/queues/welcome-email.ts] {4} fragment
export default defineQueue<{ email: string }>({
  run: async ({ payload, attempts }) => {
    const response = await fetch('https://mail.example.com/send', { method: 'POST', body: JSON.stringify(payload) })
    if (!response.ok) throw new Error(`Email failed on attempt ${attempts}`)
  },
})
```

| Job | Attempt | Result |
| --- | --- | --- |
| ada | 1 | Done |
| ben | 1 | Failed, runs again after 10 seconds |
| ben | 2 | Done |
::

## Use it when

| You need | Use |
| --- | --- |
| Background jobs that the route does not wait to finish | Queue |
| Work that starts on a cron schedule | [Schedule](/docs/schedule) |
| Durable multi-step runs with status checks | [Workflows](/docs/workflow) |

`send()` waits for the queue to accept a job, not for the job to finish. The job can start before the route replies.

## Hosts

::support-matrix{rows="queue"}
::

[Compare Queue hosts](/docs/queue/hosts).

## Limits

- A job can run more than once, so make each handler safe to repeat.
- Cloudflare: 128 KB JSON payload, `'24h'` max `delay`, 100 jobs or 256 KB per batch.
- Vercel: 100 MB JSON payload, `'7d'` max `delay`, 100 jobs per batch.
- Netlify: `'365d'` max `delay`, 26-second attempt limit, no `idempotencyKey`.
- Local driver: one process per folder, 100 dead jobs kept per queue. Deno has no Queue provider.

See [Limits and errors](/docs/queue/limits-and-errors).

## Next

- [Send your first job](/docs/queue/get-started)
- [Read the Queue server API](/docs/queue/server-api)

::agent-only
Import `defineQueue` and `useQueue` from `vite-hub/queue`. Enable with `vitehub add queue` (`queue: true` in `vitehub()`).

Queue Definitions live in `server/queues/<name>.ts` and own consumer code, retries, and concurrency. Delivery is at least once, so make handlers idempotent and keep payloads bounded.

Use Queue for independent background jobs, Schedule for clock triggers, and Workflows when several durable steps need status tracking or sleeps longer than the host's max `delay`.

`send()` and `sendBatch()` return `[error, result]`. Common runtime codes: `QUEUE_PROVIDER_FAILED`, `QUEUE_OPERATION_UNSUPPORTED`, `QUEUE_DELAY_TOO_LONG`, `QUEUE_IDEMPOTENCY_NEEDS_DATABASE`, and `QUEUE_PAYLOAD_INVALID`. Check `useQueue(name).capabilities` before passing host-specific options.

Prove enqueue, consumer execution, retry, and an invalid payload. Inspect the Nitro output for the target host.
::
