---
title: Queue
layout: landing
navigation.title: Overview
description: Send slow work to a queue so your route replies at once, and run jobs in the background on Node, Cloudflare, Vercel, or Netlify.
navigation.order: 1
icon: i-lucide-list-ordered
---

::product-hero{headline="Reply at once and run slow jobs later." tagline="Define a queue in `server/queues` and call `useQueue(name).send()` with typed payloads from any route." hosts="Node, Docker, Cloudflare, Vercel, Netlify"}
  :landing-demo{name="queue"}
::

The result list shows Cy's reminder 10 minutes after it is queued. Ben's first attempt simulates a failure. The sample consumer logs the payload instead of sending email.

::code-tree{feature="queue"}
```ts [server/api/signup.post.ts]
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { useQueue } from 'vite-hub/queue'

// Returns when the queue accepts the job, before it runs
export default defineEventHandler(async (event) => {
  const { email } = await readValidatedBody(event, body => v.parse(v.object({ email: v.string() }), body))
  const [error, result] = await useQueue('welcome-email').send({ email })
  if (error) throw error
  return result
})
```

```ts [server/queues/welcome-email.ts]
import { defineQueue } from 'vite-hub/queue'

// The file name is the queue name.
// This runs later, after the route replies.
export default defineQueue<{ email: string }>({
  run: async ({ payload, attempts }) => {
    // Send the email here
    console.log(payload.email, attempts)
  },
})
```

```ts [server/api/reminder.post.ts]
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import * as v from 'valibot'
import { useQueue } from 'vite-hub/queue'

// Run the same job in 10 minutes
export default defineEventHandler(async (event) => {
  const { email } = await readValidatedBody(event, body => v.parse(v.object({ email: v.string() }), body))
  const [error, result] = await useQueue('welcome-email').send({ email }, { delay: '10m' })
  if (error) throw error
  return result
})
```

:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'cloudflare',
    // On Cloudflare, jobs go to Cloudflare Queues
    queue: true,
  },
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'cloudflare',
      // On Cloudflare, jobs go to Cloudflare Queues
      queue: true,
    }),
  ],
})
```
:::
::

## Pick it when

Pick Queue for independent background jobs. Pick Schedule for clock triggers, or Workflows for durable multi-step runs with status checks.

::product-features
  :::product-feature-item{title="One file per queue" icon="i-lucide-file-code-2" to="/docs/queue/configure#define-a-queue"}
  Add a file in `server/queues`. Its file name is the queue name.
  :::

  :::product-feature-item{title="Delay a job" icon="i-lucide-clock-3" to="/docs/queue/server-api#queue-enqueue-options"}
  Pass `delay`, such as `'10m'`, to `useQueue(name).send()`. Cloudflare caps `delay` at `'24h'` and Vercel at `'7d'`.
  :::

  :::product-feature-item{title="Retry failed jobs" icon="i-lucide-refresh-cw" to="/docs/queue/server-api#handle-failures"}
  Queues can retry failed jobs. Write handlers that stay safe when run twice.
  :::

  :::product-feature-item{title="Node, Cloudflare, Vercel, or Netlify" icon="i-lucide-cloud-cog" to="/docs/queue/configure#drivers"}
  Node uses one process without a Postgres Database or `QUEUE_POSTGRES_URL`. Cloudflare is live-tested. Verify Vercel delivery. Netlify needs the Async Workloads extension. Deno is not supported.
  :::
::

## Next

- [Send your first job](/docs/queue/get-started)
- [Read the Queue server API](/docs/queue/server-api)
- [Compare Queue hosts](/docs/queue/hosts)

::agent-only
Use Queue to send work to a consumer that can run after the request ends. Queue Definitions own consumer code, retries, and concurrency.

Treat enqueue as a handoff. Make the job idempotent, keep payloads bounded, and choose retry behavior for the side effect. Queue configuration does not make a job exactly once.

Use a Queue for independent background work, a Schedule for when work starts,
and a Workflow when several durable steps must be inspected together.

Prove enqueue, consumer execution, retry, and a poison or invalid payload. Inspect the Nitro output for the target host.
::
