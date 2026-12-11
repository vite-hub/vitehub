---
title: Webhooks limits and errors
description: Debounce, attempt, timeout, and list limits of Webhooks, how delivery retries work, and the WEBHOOKS error codes with their fixes.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Limits

| Limit | Value |
| --- | --- |
| `debounce` | 24 hours at most, on every host. See [Hosts](/docs/webhooks/hosts#debounce-and-retries-on-each-host). |
| Answer time of the receiver | 10 seconds |
| Attempts of one delivery | 4: one delivery and three retries |
| Webhook name | Lowercase letters, digits, and dashes |
| Body | JSON data. The Queue of the host limits the size of a wake, not of the body, because the body stays in the Database. |
| `listWebhookDeliveries()` and `listPendingWebhookDeliveries()` page | 100 by default, 500 at most |
| Finished deliveries | `sent` and `cancelled` ones stay 7 days, `dead` ones 30 days. See [Retention](/docs/webhooks/configure#retention). |
| Member endpoints | One for each member. `owner` at most 256 characters, `name` 120, `agent` 64, the URL 2,048, and the secret 1,024. |

## Delivery

Delivery is at-least-once. Receivers can see duplicates (for example after a 10-second timeout or a mid-post server crash). Every retry reuses the same `x-vitehub-delivery` header, so deduplicate by that id.

A delivery fails on any non-2xx status, redirect, 10-second timeout, or connection failure. `lastError` describes the failure; `lastStatus` contains the HTTP status if the receiver answered, or `null` otherwise. A retryable failure returns to `pending` when Queue can retry. A delivery goes `dead` after 4 failed attempts, or after the first failed member POST without Queue. Fix the receiver and call `redeliverWebhookDelivery()`.

A `sending` delivery abandoned by a crashed server unlocks after 70 seconds for the next Queue wake. Member sends schedule a wake only when they have a target URL and the app has Queue. After the same 70 seconds, another member send with the same `key` can take over, even without Queue.

## Errors

`sendWebhook()` and the delivery functions return `[error, data]`. When `error` is set, it has `code`, `why`, `fix`, and `docs`, a link to the code page. Definition and build errors throw.

```ts [server/webhooks/team.ts]
import { defineWebhook } from 'vite-hub/webhooks'

export default defineWebhook({ url: 'TEAM_WEBHOOK_URL', secret: 'TEAM_WEBHOOK_SECRET' })
```

```ts [server/utils/send-or-skip.ts]
import { sendWebhook } from 'vite-hub/webhooks'

/** Sends to the team when the app has the variables, and skips it in a preview without them. */
export async function sendOrSkip(body: { text: string }) {
  const [error, delivery] = await sendWebhook('team', body, { event: 'app.note' })
  if (error?.code === 'WEBHOOKS_URL_UNSET' || error?.code === 'WEBHOOKS_SECRET_UNSET') return null
  if (error) throw error
  return delivery.id
}
```

See [Webhooks diagnostics](/docs/webhooks/diagnostics) for every error code and how to fix it.
