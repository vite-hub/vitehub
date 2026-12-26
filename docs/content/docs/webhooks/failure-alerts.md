---
title: Alert on failed runs
description: Send a webhook when an Agent Invocation, a Workflow run, a Schedule run, a Queue job, or onPaid of an order fails, such as a message in a Slack channel.
navigation.title: Failure alerts
navigation.order: 9
icon: i-lucide-siren
---

List `events` in a webhook, and ViteHub sends it each failed run by itself. You do not call `sendWebhook()`.

```ts [server/webhooks/alerts.ts]
import { defineWebhook } from 'vite-hub/webhooks'

export default defineWebhook({
  url: 'ALERTS_WEBHOOK_URL',
  secret: 'ALERTS_WEBHOOK_SECRET',
  events: ['invocation.failed', 'workflow.failed', 'schedule.failed', '@queue.failed', '@payment.failed'],
  debounce: '10 minutes',
})
```

Use `@` in the subscription for Queue and Payments alerts. The signed body and header omit the `@`. Without it, you subscribe to an app event of the same name.

| Event | ViteHub sends it when |
| --- | --- |
| `invocation.failed` | An Agent Invocation fails and no retry is left. A queued Channel delivery that will run again does not send it. |
| `workflow.failed` | A Workflow run fails after its step retries. A failed step that OpenWorkflow or Cloudflare will try again does not send it. |
| `schedule.failed` | The `run` of a Schedule throws. |
| `queue.failed` | A Queue job fails and no retry is left. An attempt that will run again does not send it. See [Queue jobs](#queue-jobs). |
| `payment.failed` | `onPaid` throws for the first time for an order. See [Payments](#payments). |

The `debounce` is optional. With it, failures of the same Agent, Workflow, Schedule, or Queue in the window collapse into one delivery with the last failure, and `x-vitehub-events` counts them. A Workflow that fails 50 times in 10 minutes gives one alert, not 50. Other Workflows still get their own alert. All `payment.failed` events share one window, so 30 failed orders give one alert.

## The body

The receiver gets the event in `x-vitehub-event` and this JSON body, signed like every delivery:

```json
{
  "event": "workflow.failed",
  "workflow": "send-digest",
  "runId": "digest-2026-11-18",
  "error": { "message": "SMTP timeout", "code": "EMAIL_SEND_FAILED" },
  "failedAt": "2026-11-18T07:00:04.120Z",
  "text": "The Workflow run digest-2026-11-18 of \"send-digest\" failed: SMTP timeout"
}
```

| Event | Fields |
| --- | --- |
| `invocation.failed` | `agent` (the Agent name, or `null`), `invocationId` |
| `workflow.failed` | `workflow`, `runId` |
| `schedule.failed` | `schedule`, `runId` |
| `queue.failed` | `queue`, `jobId` |
| `payment.failed` | `order` |

Every event also has `error.message`, `error.code` when the error has a code, `failedAt`, and `text`: one line for a person to read. An Agent with `redactError` sends the redacted error. The type of the body is `WebhookEventBody` from `vite-hub/webhooks`.

## Queue jobs

ViteHub sends `queue.failed` once per job, from the process that ran its last attempt. `error` is the error that the job store keeps: outside development, a plain `Error` becomes `[vitehub] Queue Delivery failed.`, and a ViteHub error keeps its message and code. The internal `vitehub-webhooks` Queue never sends it, so a receiver that is down does not start a loop.

Each driver sends it only when its code can know that no retry is left:

| Driver | Sends `queue.failed` when | Does not send it when |
| --- | --- | --- |
| local, postgres | The last attempt throws, the job throws a non-retryable error, the job expires, or the process stopped during the last attempt. The next worker that finds the job sends it. | Never skips a dead job. |
| Cloudflare | The last attempt throws, or ViteHub acknowledges a non-retryable error. | `deadLetter` is set, because that Queue runs the job next. `onError` returns `"ack"`. The Worker stops during the last attempt, because Cloudflare does not call ViteHub again. |
| Netlify | The last attempt throws, or the job throws a non-retryable error. | The function stops during the last attempt, because Netlify does not call ViteHub again. |
| Vercel | The last attempt throws, the job throws a non-retryable error, or the job reaches the end of its retention. | `callbackOptions.retry` returns a directive, because your code then decides. The function stops during the last attempt, because Vercel does not deliver the job again. |

With `createCloudflareQueueBatchHandler()`, pass the same `deadLetter` as the Queue Definition.

## Payments

ViteHub sends `payment.failed` when `onPaid` throws for the first time for an order. Stripe sends the event again and `payments.retry()` runs `onPaid` again, but these later runs do not send it, so one broken order gives one alert. ViteHub does not wait for the last Stripe retry, which can come 3 days later. The order stays `paid` until a run succeeds. See [When Stripe stops sending an event](/docs/payments/limits-and-errors#when-stripe-stops-sending-an-event).

The body has the order. It includes a ViteHub error code only if it starts with an uppercase letter and contains only uppercase letters, digits, and underscores. Use a fixed code and keep customer data out of the code and order ID. The thrown message can quote an email, so `error.message` always says "The onPaid handler threw an error." To check the latest failure, run `vitehub payments get <order>`. A successful retry or user deletion clears the handler error. Payment warnings remain in `lastError`. A run that stops without a throw, such as a process crash, sends no alert, and the next run that throws sends it.

## Slack and Discord

A Slack [incoming webhook](https://api.slack.com/messaging/webhooks) shows the `text` field as the message. Set `ALERTS_WEBHOOK_URL` to the Slack URL. Slack does not check the signature, but `secret` is still required, so set `ALERTS_WEBHOOK_SECRET` to any random value.

For Discord, add `/slack` to the end of the Discord webhook URL. Discord then reads the same `text` field.

## Where it runs

The process that runs the failed code must load the app's Webhooks. A cron that runs in the app's Nitro server can send `schedule.failed`: a Cloudflare cron in the app's Worker, a Vercel cron route in the app's server function, and a Netlify scheduled function with its copy of the server bundle. Standalone cron entries, such as `Deno.cron` and `providerOutput: 'standalone'` output, do not load the app's Webhooks and do not send alerts. A Vercel Workflow that runs in the Workflow DevKit (a `native` entry) does not send `workflow.failed` because it runs in a separate sandbox.
