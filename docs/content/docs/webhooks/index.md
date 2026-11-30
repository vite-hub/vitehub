---
title: Webhooks
layout: landing
navigation.title: Overview
description: Send your app's events to external URLs with HMAC signatures, retries, and a durable debounce window, such as 30 minutes, on every host.
navigation.order: 1
icon: i-lucide-webhook
---

::product-hero{headline="Send signed events to external URLs with retries." tagline="Define `server/webhooks` files and call `sendWebhook()`." hosts="Node, Docker, Cloudflare, Vercel"}
  :landing-demo{name="webhooks"}
::

::code-tree
```ts [server/webhooks/t3.ts]
import { defineWebhook } from 'vite-hub/webhooks'

// One file is one webhook. The values are names of server variables.
export default defineWebhook({
  url: 'T3_WEBHOOK_URL',
  secret: 'T3_WEBHOOK_SECRET',
  debounce: '30 minutes',
})
```

```ts [server/comments.ts]
import { defineComments } from 'vite-hub/comments'
import { sendWebhook } from 'vite-hub/webhooks'

// 10 comments in 30 minutes give one delivery with the last body
export const comments = defineComments({
  onComment: async ({ thread, message }) => {
    const [error] = await sendWebhook('t3', { thread: thread.id, message: message.body }, { event: 'comments.comment' })
    if (error) console.error(error)
  },
})
```

```bash [.env]
T3_WEBHOOK_URL=https://example.com/hooks/vitehub
T3_WEBHOOK_SECRET=...
```
::

## Pick it when

Pick Webhooks to notify external URLs. Pick Queue for internal jobs, or `verifyWebhook()` to receive incoming webhooks.

::product-features
  :::product-feature-item{title="Sign from env vars" icon="i-lucide-key-round" to="/docs/webhooks/server-api#the-request"}
  Name URL and secret env vars in `defineWebhook()`. Posts send GitHub or Stripe HMAC-SHA256 signatures.
  :::

  :::product-feature-item{title="Collapse bursts with debounce" icon="i-lucide-timer" to="/docs/webhooks/configure#debounce"}
  Set `debounce` up to 24 hours. Matching sends collapse to the latest body across restarts.
  :::

  :::product-feature-item{title="Up to 4 attempts" icon="i-lucide-refresh-cw" to="/docs/webhooks/limits-and-errors#delivery"}
  Deliver at least once with 10-second timeouts. Four failed attempts mark it `dead` under one ID.
  :::

  :::product-feature-item{title="Inspect or redeliver runs" icon="i-lucide-search" to="/docs/webhooks/server-api#inspect-and-operate"}
  Call `vite-hub/webhooks/runtime` from trusted code to list, flush, cancel, or redeliver deliveries.
  :::

  :::product-feature-item{title="Needs Queue and SQLite" icon="i-lucide-database" to="/docs/webhooks/hosts#host-support"}
  SQLite on Node, libSQL on Vercel, D1 on Cloudflare. No Postgres, Netlify, or Deno.
  :::
::

## Next

- [Send a webhook](/docs/webhooks/get-started)
- [Read the Webhooks server API](/docs/webhooks/server-api)
