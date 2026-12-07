---
title: Workflow steps
description: Run work in step.do(), set retries and a timeout per step, follow the rules for code in run, and stop retries with NonRetryableError.
navigation.title: Steps
navigation.order: 7
icon: i-lucide-list-checks
---

A step is one unit of work that the host saves. `step.do(name, fn)` runs `fn`, saves the result under `name`, and returns it. When the run replays after a sleep, a crash, or a deploy, a saved step returns its result and `fn` does not run again.

```ts [server/workflows/send-invoice.ts]
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow<{ orderId: string }>({
  async run(event, step) {
    const invoice = await step.do('create invoice', async () => {
      return { number: `INV-${event.payload.orderId}`, total: 4200 }
    })

    await step.do('email invoice', { retries: { limit: 5, delay: '30 seconds' }, timeout: '20 seconds' }, async ({ attempt, signal }) => {
      const response = await fetch('https://mail.example.com/send', {
        method: 'POST',
        body: JSON.stringify({ invoice, attempt }),
        signal,
      })
      if (!response.ok) throw new Error(`Mail service returned ${response.status}`)
    })

    return invoice
  },
})
```

## Name each step

The name is the key of the saved result. Give each step a name that tells what it does. When a loop calls `step.do()` with the same name, ViteHub adds a suffix by call order (`send`, `send#2`, `send#3`), so each call keeps its own result.

```ts [server/workflows/notify-team.ts]
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow<{ emails: string[] }>({
  async run(event, step) {
    for (const email of event.payload.emails) {
      await step.do('send', async () => ({ email, sent: true }))
    }
  },
})
```

## Set retries

When `fn` throws, the host runs the step again. Without options, a step gets these retries:

| Option | Default | Meaning |
| --- | --- | --- |
| `retries.limit` | `3` | Retries after the first attempt. `0` runs the step once. |
| `retries.delay` | `'10 seconds'` | The wait before the first retry. A [duration](/docs/workflows/sleep-and-events#durations). |
| `retries.backoff` | `'exponential'` | `'constant'` keeps `delay`. `'linear'` waits `delay` times the retry number. `'exponential'` doubles the wait after each retry. |

When the last retry fails, the run fails. Its `error` has the `message` and `name` of the last error.

## Set a timeout

`timeout` is the time limit of one attempt. When it passes, `signal` aborts and the attempt fails with `WORKFLOW_STEP_TIMEOUT`. Then the step retries as its `retries` say. Pass `signal` to `fetch()` and to other calls that accept it, so the work stops with the attempt.

Without `timeout`, the host limit applies. Cloudflare stops an attempt after 10 minutes by default.

## Use `attempt` and `signal`

The callback gets one object:

- `attempt` is `1` on the first run of the step, `2` on the first retry, and so on.
- `signal` is an `AbortSignal`. It aborts when the `timeout` of the step passes.

## Results are JSON

The host saves the result as JSON on every host, and the type of `step.do()` says so:

- A `Date` comes back as its ISO string.
- An `undefined` value in an object goes away.
- A function or a class instance does not survive.

Return plain data. Return `undefined` when the step has no result.

## Stop retries with `NonRetryableError`

Throw `NonRetryableError` when another attempt cannot help, such as for a payment that the bank declined. The run fails at once, without retries.

```ts [server/workflows/charge.ts]
import { defineWorkflow, NonRetryableError } from 'vite-hub/workflow'

export default defineWorkflow<{ cardToken: string, amount: number }>({
  async run(event, step) {
    return await step.do('charge card', async () => {
      if (event.payload.amount <= 0) throw new NonRetryableError('The amount must be more than 0.')
      return { charged: event.payload.amount }
    })
  },
})
```

The run `error` keeps the name `NonRetryableError` and the message. Local Cloudflare dev (workerd) is different: the run fails, but it does not keep the name or the message. See [Hosts](/docs/workflows/hosts#what-each-host-reports).

## Rules for code in `run`

The host runs `run` again on each replay, and saved steps return their results. So code outside `step.do()` must give the same result each time. The build checks rules 1 to 7 for every host. A broken rule fails the build with `WORKFLOW_VERCEL_RUN_UNSUPPORTED`, because Vercel cannot run that code.

1. Write `run` in the object that the file default-exports with `defineWorkflow({ ... })`.
2. Name the second parameter, such as `step`. Do not destructure it.
3. Call `step.do()` directly in `run`, with 2 or 3 arguments and no spread.
4. Write the callback inline, or import it. A function that `run` creates cannot be the callback.
5. Write the options as an object literal with no spread. `retries` must be an object literal with no spread, and `retries.limit` a whole number. `delay`, `backoff`, and `timeout` can be variables.
6. Use `step` only to call its methods in `run`, such as `step.do()` or `step.sleep()`. Do not pass it to a function, save it in a variable, or call its methods in a callback.
7. A callback can read values of `run`, such as `invoice` above, only when they are JSON.
8. Put each side effect and each value that changes, such as `Date.now()`, `Math.random()`, or a database read, in a step.

```ts fragment
// Wrong: Date.now() runs again on each replay and gives a new value
const startedAt = Date.now()
await step.do('log', async () => console.log(startedAt))
```

Move the value into a step:

```ts [server/workflows/good.ts]
import { defineWorkflow } from 'vite-hub/workflow'

export default defineWorkflow({
  async run(event, step) {
    const startedAt = await step.do('read clock', () => Date.now())
    await step.do('log', async () => console.log(startedAt))
  },
})
```

## Make steps safe to run twice

A host can run a step again after its side effect worked, for example when the process stops before the host saves the result. Write each step so that a second run does no harm: upsert by a key, or pass an idempotency key to the API that you call.
