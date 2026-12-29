---
title: Webhooks
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Send your app's events to external URLs with HMAC signatures, retries, and a durable debounce window, such as 30 minutes.
navigation.order: 1
icon: i-lucide-webhook
---

::product-hero{install="pnpm add @vite-hub/webhooks" headline="Send signed events with retries and debounce." tagline="Define targets in `server/webhooks/` with `defineWebhook()` and send events with `sendWebhook()` from `vite-hub/webhooks`."}
  :landing-demo{name="webhooks"}
::

## How it works

::how-it-works
### [Group the sends](/docs/webhooks/configure#debounce)

Each send restarts the wait. The receiver gets one request with the last body.

```ts [server/webhooks/t3.ts] {4} fragment
export default defineWebhook({
  url: 'T3_WEBHOOK_URL',
  secret: 'T3_WEBHOOK_SECRET',
  debounce: '30 minutes',
})
```

| Time | Comment | Delivery |
| --- | --- | --- |
| 10:01 | First | Due at 10:31 |
| 10:30 | Tenth | Due at 11:00 |
| 11:00 | None | One request, `x-vitehub-events: 10` |

### [Send the comment](/docs/webhooks/limits-and-errors#delivery)

A failed request runs again with the same ID, so the receiver can skip duplicates.

```ts [server/comments.ts] {2} fragment
onComment: async ({ thread, message }) => {
  const [error] = await sendWebhook('t3', { thread: thread.id, message: message.body }, { event: 'comments.comment' })
  if (error) console.error(error)
},
```

| Attempt | Receiver answers | Delivery |
| --- | --- | --- |
| 1 | `500` | `pending` |
| 2 | `200` | `sent` |
| 4, all failed | `500` | `dead` |
::

## Use it when

| You need | Use |
| --- | --- |
| Outbound signed webhooks with debounce and retries | Webhooks |
| Internal background jobs inside your app | [Queue](/docs/queue) |
| Incoming webhooks and two-way chat platforms | [Channels](/docs/channels) |

## Hosts

::support-matrix{scope="webhooks"}
::

Definitions need Queue and a SQLite-compatible Default Database, not Postgres. [Compare Webhooks hosts](/docs/webhooks/hosts).

## Limits

- `debounce` is at most 24 hours on every host.
- Queued deliveries make up to 4 attempts. The receiver timeout is 10 seconds, and a stuck `sending` run frees after 70 seconds.
- Retention keeps `sent` and `cancelled` deliveries for 7 days and `dead` ones for 30 days.

See [Limits and errors](/docs/webhooks/limits-and-errors).

## Next

- [Send a webhook](/docs/webhooks/get-started)
- [Configure debounce and retention](/docs/webhooks/configure)
- [Read the server API](/docs/webhooks/server-api)

::agent-only
Use Webhooks to send signed outbound events from `server/webhooks/<name>.ts` via `defineWebhook()` and `sendWebhook()` from `vite-hub/webhooks`. Install `@vite-hub/webhooks`. Definitions also need Queue and a SQLite, libSQL, or D1 Default Database.

Pass server env variable names for `url` and `secret` in `defineWebhook()`, never literal secrets. Handle `[error, delivery]` tuples from `sendWebhook()`; treat `WEBHOOKS_URL_UNSET` or `WEBHOOKS_SECRET_UNSET` explicitly when optional in previews. To verify incoming webhooks in a plain route without Channels, use `verifyWebhook()` from `vite-hub/env`.

Prove a signed delivery, a debounced burst collapsing to one delivery with `x-vitehub-events`, and a retry keeping the same `x-vitehub-delivery` ID.
::
