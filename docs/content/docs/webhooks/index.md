---
title: Webhooks
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Send your app's events to external URLs with HMAC signatures, retries, and a durable debounce window, such as 30 minutes, on every host.
navigation.order: 1
icon: i-lucide-webhook
---

::product-hero{install="pnpm add @vite-hub/webhooks" headline="Send signed events with retries and debounce." tagline="Define targets in `server/webhooks/` with `defineWebhook()` and send events with `sendWebhook()` from `vite-hub/webhooks`."}
  :landing-demo{name="webhooks"}
::

## Use it when

| You need | Use |
| --- | --- |
| Outbound signed webhooks with debounce and retries | Webhooks |
| Internal background jobs inside your app | [Queue](/docs/queue) |
| Incoming webhooks and two-way chat platforms | [Channels](/docs/channels) |

## Hosts

::support-matrix{rows="queue,database"}
::

[Compare Webhooks hosts](/docs/webhooks/hosts).

## What you get

- [Signed requests from env](/docs/webhooks/server-api#the-request): name URL and secret variables in `defineWebhook()`. Posts send GitHub or Stripe HMAC-SHA256 signatures.
- [Durable debounce](/docs/webhooks/configure#debounce): collapse bursty sends into one delivery with the latest body across restarts.
- [Retries under one ID](/docs/webhooks/limits-and-errors#delivery): deliver at least once with one `x-vitehub-delivery` ID, marking failed runs `dead`.
- [Inspect and redeliver](/docs/webhooks/server-api#inspect-and-operate): list, flush, cancel, or redeliver runs from `vite-hub/webhooks/runtime`.
- [Member endpoints](/docs/webhooks/member-endpoints): let each member register one signed endpoint with URL checks and failure alerts.

## Limits

- `debounce` is at most 24 hours on every host.
- Each delivery makes up to 4 attempts with a 10-second receiver timeout, and a stuck `sending` run frees after 70 seconds.
- Retention keeps `sent` and `cancelled` deliveries for 7 days and `dead` ones for 30 days. Requires Queue and SQLite, libSQL, or D1; no Postgres, Netlify, or Deno.

See [Limits and errors](/docs/webhooks/limits-and-errors).

## Next

- [Send a webhook](/docs/webhooks/get-started)
- [Configure debounce and retention](/docs/webhooks/configure)
- [Read the server API](/docs/webhooks/server-api)

::agent-only
Use Webhooks to send signed outbound events from `server/webhooks/<name>.ts` via `defineWebhook()` and `sendWebhook()` from `vite-hub/webhooks`. Install `@vite-hub/webhooks` along with Queue and a SQLite, libSQL, or D1 Default Database.

Pass server env variable names for `url` and `secret` in `defineWebhook()`, never literal secrets. Handle `[error, delivery]` tuples from `sendWebhook()`; treat `WEBHOOKS_URL_UNSET` or `WEBHOOKS_SECRET_UNSET` explicitly when optional in previews. To verify incoming webhooks in a plain route without Channels, use `verifyWebhook()` from `vite-hub/env`.

Prove a signed delivery, a debounced burst collapsing to one delivery with `x-vitehub-events`, and a retry keeping the same `x-vitehub-delivery` ID.
::
