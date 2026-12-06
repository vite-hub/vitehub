---
title: What is durable execution? Steps, retries, replay, and idempotency
seo.title: "What is durable execution? Steps, retries, replay"
description: "Durable execution saves the result of each step, so a failed job continues from that step. See an example and what ViteHub Workflows store on each host."
navigation.title: Durable execution
navigation.order: 41
navigation.group: Concepts
icon: i-lucide-history
---

Durable execution means a job saves each step's result outside the process. When a step fails, the engine retries only that step. When the process stops, the engine replays the job: finished steps return their saved result, and the job continues from the unfinished step. A step can still run more than once, so it must be idempotent (safe to repeat). In ViteHub, a Workflow is durable only when its provider stores the steps: Cloudflare Workflows, OpenWorkflow with Postgres or SQLite, or Workflow DevKit on Vercel. Inline runs are not, such as `vite dev` with the Vercel host, Agent turns on Vercel, and a Vercel build that cannot compile a Workflow (`WORKFLOW_VERCEL_RUN_UNSUPPORTED`).

## How durable execution works

A durable engine needs four parts:

1. **Named steps.** The job is a function that calls steps. Each step has a stable name, such as `charge card`.
2. **A step log.** When a step returns, the engine stores its name and result. The result must be plain data.
3. **Replay.** To continue, the engine runs the job function from the start. Steps in the log return their saved result. The first step not in the log runs for real.
4. **Retries.** When a step throws, the engine waits and runs only that step again, up to a limit.

Code outside a step runs again on each replay, so keep side effects (a payment, an email, a database write) inside steps. Cloudflare's [rules of Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/) give the same rules.

### Why steps must be idempotent

The log saves a result after the step returns. If the process stops between the payment API call and the save, the step runs again on replay. Fix it in the step: send the same idempotency key on every attempt, such as `charge:order_1042`, and the payment API returns the first result again. [Stripe's idempotent requests](https://docs.stripe.com/api/idempotent_requests) work this way.

Durable execution gives "at least once" per step. "Exactly once" for a side effect comes only from the step and the API it calls.

## Worked example: a checkout job that fails at step 2

Order `order_1042` costs $42.00. The job has three steps:

1. Charge the card.
2. Create a shipment at the shipping API.
3. Send the receipt email.

At 12:00:00 the job starts. Step 1 charges $42.00 and returns `{ chargeId: 'ch_1' }`. At 12:00:01 the shipping API returns `503`, and step 2 throws.

**Without durable execution**, the job fails. A retry runs the whole job, including step 1. Without an idempotency key, the customer pays $84.00.

**With durable execution**, the log has step 1's result, so the engine retries only step 2. With ViteHub's step defaults on OpenWorkflow, retries come at 12:00:11 and 12:00:31 (10 seconds, then 20). If the shipping API is back at 12:00:31, step 2 returns a tracking id, step 3 sends the receipt, and the card was charged once.

**If the process stops** during step 2, such as in a deploy at 12:00:05, the job starts again on another process. Step 1 returns `{ chargeId: 'ch_1' }` from the log without calling the payment API. Step 2 runs again.

**If every attempt fails**, the step and the run fail. The log still has step 1's result. Your code decides what to do next, such as a refund with the saved `chargeId`.

## What ViteHub stores on each host

Every host runs `step.do(name, options, fn)` with the default retry policy `limit: 3`, `delay: '10 seconds'`, `backoff: 'exponential'`. A step can set its own `retries` and `timeout`. See [Retries and sleeps](/docs/workflows/limits-and-errors#retries-and-sleeps).

| Where the run executes | Provider | Step results saved | Retries of a failed step | Survives a process stop |
| --- | --- | --- | --- | --- |
| Cloudflare Workers | Cloudflare Workflows | Yes, by Cloudflare | Up to 3 retries after the first attempt, exponential backoff from 10 seconds | Yes |
| Node or Docker, also `vite dev` with the `node` host | OpenWorkflow | Yes, in your Postgres or SQLite database | Up to 3 retries after the first attempt, exponential backoff from 10 seconds | Yes, while the database survives |
| Vercel, every discovered Workflow | Workflow DevKit | Yes, for each `step.do()` | Up to 3 retries after the first attempt, exponential backoff from 10 seconds | Yes |
| Vercel, Agent turns | Inline | No | None | No |

Cloudflare reads `limit` as the number of retries (see its [retry docs](https://developers.cloudflare.com/workflows/build/sleeping-and-retrying/)). OpenWorkflow counts attempts, so ViteHub sends it `maximumAttempts: 4`, `initialInterval: '10000ms'`, and `backoffCoefficient: 2`. Workflow DevKit reads `limit` as `maxRetries`, and ViteHub applies `delay` and `backoff` as the retry wait.

An inline run executes `run` in the current process, kept alive after the response by the host's `waitUntil()` if it has one. Steps run in order and nothing saves their results. A finished inline run's result stays in memory for five minutes, up to 1,024 runs, and a restart loses it. If the request has no Cloudflare Workflow binding, the Workflow also runs inline.

::warning
On Node or Docker, ViteHub selects OpenWorkflow, and each server runs its worker. It keeps runs in Postgres when `OPENWORKFLOW_POSTGRES_URL` is set or the app has a Postgres Default Database, else in `.vitehub/data/openworkflow.sqlite.db`. `vite dev` always uses that SQLite file unless you set `workflow.remote`. Only discovered Workflow files are durable. That SQLite file is lost when a container file system is replaced. Read [Workflow hosts](/docs/workflows/hosts#run-workflows-on-node) before production.
::

## Build the checkout Workflow in ViteHub

The Workflow Definition below turns on Workflow. On Node, ViteHub selects OpenWorkflow:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {},
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub()],
})
```
:::
::

On Cloudflare, set `host: 'cloudflare'`, with the same Workflow files.

Write the Workflow as one file. Each `step.do()` is one durable step with a name. Do not rename a step while runs are in progress, because the new name is not in their step log.

```ts [server/workflows/checkout.ts]
import { defineWorkflow } from 'vite-hub/workflow'

interface Order { orderId: string, amountCents: number, email: string }

export default defineWorkflow<Order>({
  async run(event, step) {
    const order = event.payload
    // This code runs again on each replay. Keep side effects in step.do().
    // Each step sends the same key on every attempt. Replace the example.com URLs with your services.
    const charged = await step.do('charge card', async () => {
      const response = await fetch('https://payments.example.com/charges', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': `charge:${order.orderId}` },
        body: JSON.stringify({ amount: order.amountCents, currency: 'usd' }),
      })
      if (!response.ok) throw new Error(`Payment API returned ${response.status}`)
      const charge = await response.json() as { id: string }
      return { chargeId: charge.id }
    })

    const shipped = await step.do('create shipment', async () => {
      const response = await fetch('https://shipping.example.com/shipments', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': `ship:${order.orderId}` },
        body: JSON.stringify({ reference: order.orderId }),
      })
      // A 503 throws here. The host retries this step only.
      if (!response.ok) throw new Error(`Shipping API returned ${response.status}`)
      const shipment = await response.json() as { trackingId: string }
      return { trackingId: shipment.trackingId }
    })

    // Use an email API that accepts an idempotency key, or record that the receipt was sent.
    return await step.do('send receipt', () => ({ orderId: order.orderId, chargeId: charged.chargeId, trackingId: shipped.trackingId, receiptSent: true }))
  },
})
```

Start the run with an id from the order:

```ts [server/api/checkout.post.ts]
import { defineEventHandler, HTTPError, readBody } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  const order = await readBody<{ orderId: string, amountCents: number, email: string }>(event)
  if (!order) throw new HTTPError({ status: 400, message: 'Order body is required' })
  const [error, run] = await useWorkflow('checkout').start(order, { id: `checkout-${order.orderId}` })
  if (error) throw error
  return run
})
```

The id is the run id on every host, so a double click does not start a second checkout, and `useWorkflow('checkout').get()` reads the run with the same id. Start with a letter, a digit, or `_`, then use only letters, digits, `-`, and `_` in the id, up to 100 characters. `start()` returns the error `WORKFLOW_RUN_ID_INVALID` for another id before it calls the host.

## Inspect the run

`start()` returns `[error, run]`. The run has an `id` and a `status`. Read the run later with [`get()`](/docs/workflows/server-api#inspect-a-run), or from the CLI while the dev server runs:

```bash [Terminal]
pnpm vitehub workflow start checkout '{"orderId":"order_1042","amountCents":4200,"email":"ada@example.com"}'
pnpm vitehub workflow runs get <runId>
pnpm vitehub inspect definitions --kind workflow
```

The status is one of `queued`, `running`, `waiting`, `paused`, `completed`, `failed`, `cancelled`, or `unknown`. On OpenWorkflow, `start()` only puts the run in storage. The worker in your server executes it, and the run stays `queued` until a worker takes it. To see step 2 fail and retry, point the `create shipment` step at a URL that returns `503`.

## Durable steps on Vercel

A Vercel build never runs a discovered Workflow inline. It compiles `run` and each `step.do()` callback into Workflow DevKit `'use workflow'` and `'use step'` functions, so the checkout above is durable as written. Call `step.do()` directly in `run`, with an inline callback. See [Workflow hosts](/docs/workflows/hosts) for the build rules.

## Related

- [Start your first Workflow](/docs/workflows/get-started): a two-step Workflow from a route.
- [Workflow steps](/docs/workflows/steps): runs, durable steps, retries, and replay rules.
- [Workflow hosts](/docs/workflows/hosts): providers and storage for each host.
- [Workflow server API](/docs/workflows/server-api): start, inspect, cancel, and resume runs.
- [Choose Queue, Workflow, or Schedule](/docs/guides/background-jobs): when a Queue is enough.
