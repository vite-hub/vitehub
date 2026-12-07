---
title: Sleep and events
description: Pause a Workflow run for a duration or until a date, and wait for an event that another request sends with sendEvent().
navigation.title: Sleep and events
navigation.order: 8
icon: i-lucide-hourglass
---

A run can wait for hours or days without a process that waits with it. Durable hosts save the run, free the worker, and continue the run when the wait ends.

```ts [server/workflows/trial.ts]
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow<{ userId: string, endsAt: string }>({
  async run(event, step) {
    await step.sleep('wait 3 days', '3 days')
    await step.do('send tips', async () => ({ userId: event.payload.userId }))

    await step.sleepUntil('wait for trial end', new Date(event.payload.endsAt))

    const upgrade = await step.waitForEvent<{ plan: string }>('wait for upgrade', { type: 'upgraded', timeout: '2 days' })
    if (!upgrade) return await step.do('close trial', async () => ({ closed: true }))
    return { plan: upgrade.payload.plan }
  },
})
```

## Sleep for a duration

`step.sleep(name, duration)` waits for the [duration](#durations). While the run sleeps, `get(id)` reports the status `waiting`.

## Sleep until a date

`step.sleepUntil(name, date)` waits until `date`. A date in the past returns at once. Use it for a calendar time, such as the first day of next month.

## Durations

Every option that takes a duration reads it the same way on every host: `step.sleep()`, `timeout`, `retries.delay`, `waitForEvent()`, and `start({ delay })`.

A duration is a string: a number and a unit, with or without a space, such as `'30s'`, `'5 minutes'`, or `'1 day'`. A number is not a duration. `step.sleep('nap', 1500)` fails with `RUNTIME_DURATION_INVALID`, and its fix shows `'1500ms'` or `'1.5s'`.

| Unit | Forms |
| --- | --- |
| Milliseconds | `ms`, `millisecond`, `milliseconds` |
| Seconds | `s`, `sec`, `secs`, `second`, `seconds` |
| Minutes | `m`, `min`, `mins`, `minute`, `minutes` |
| Hours | `h`, `hr`, `hrs`, `hour`, `hours` |
| Days | `d`, `day`, `days` |
| Weeks | `w`, `week`, `weeks` |

There is no month or year, because their length changes. Use `step.sleepUntil()` with a `Date`, or pass a `Date` as the `delay` of `start()`. An invalid duration in a step fails with `WORKFLOW_SLEEP_DURATION_INVALID`. In `start()`, it returns `RUNTIME_DURATION_INVALID`. A `Date` that the host cannot hold returns `RUNTIME_DELAY_INVALID`.

## Wait for an event

`step.waitForEvent(name, options)` waits until another request sends an event to the run. It returns `{ type, payload, timestamp }`.

- `type` waits only for events of that type. Without it, the type is the step name, on every host. So `waitForEvent('approval')` waits for `sendEvent(id, { type: 'approval' })`.
- `timeout` is the longest wait. When it passes, `waitForEvent()` returns `null`. Without it, the run waits until an event comes.

Send the event with `sendEvent()` from a route, for example from a webhook:

```ts [server/api/billing/webhook.post.ts]
import * as v from 'valibot'
import { defineEventHandler, readValidatedBody } from 'vite-hub/server'
import { useWorkflow } from 'vite-hub/workflow'

export default defineEventHandler(async (event) => {
  // Check the webhook signature before you trust the body
  const body = await readValidatedBody(event, v.object({ runId: v.string(), plan: v.string() }))
  const [error] = await useWorkflow('trial').sendEvent(body.runId, { type: 'upgraded', payload: { plan: body.plan } })
  if (error) throw error
  return { ok: true }
})
```

The event payload is JSON. The type argument of `waitForEvent<T>()` tells TypeScript its shape, but nothing checks it. Check the payload in the step that uses it.

## An early event is kept

An event that comes before the run calls `waitForEvent()` is kept for the run. The next `waitForEvent()` with a matching type, or a matching step name when it sets no `type`, returns it at once. So the order of `start()` and `sendEvent()` does not matter.

An event for a run that already ended returns `WORKFLOW_EVENT_NOT_WAITING`.

## Use the run id as the address

`sendEvent()` needs the run id. Pass it to the service that replies, or set your own id with `start(payload, { id })`, such as `trial-${userId}`. Then the webhook can build the id from data it already has. See [custom ids](/docs/workflows/server-api#set-the-run-id).

## Host differences

- Durable hosts keep sleeps and waits across restarts and deploys. Cloudflare and OpenWorkflow accept waits of up to 365 days.
- In `vite dev` without a durable driver, the run waits with a timer in the dev server. A restart loses it.
- On Vercel, `sendEvent()` can take up to 10 seconds when the run has not reached its first wait yet.
- In local Cloudflare dev (workerd), a sleeping run reports `running`, not `waiting`.
