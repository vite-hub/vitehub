---
title: Rate Limit
layout: landing
navigation.title: Overview
description: Add an API rate limiter to your server routes. Limit requests per client or user, and reject the extra ones with HTTP 429 on Node or Cloudflare.
seo.title: API rate limiter for Vite apps with ViteHub
navigation.order: 1
icon: i-lucide-gauge
---

::product-hero{headline="Cap requests per client and return 429." tagline="Call `requireRateLimit()` in a route to count by IP or `key`." hosts="Node, Docker, Cloudflare"}
  :landing-demo{name="rate-limit"}
::

::code-tree{feature="rateLimit"}
:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    // On Node, counts stay in memory. Turn on shared KV to share them.
    rateLimit: true,
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      // On Node, counts stay in memory. Turn on shared KV to share them.
      rateLimit: true,
    }),
    nitro(),
  ],
})
```
:::
:::framework{name="Vite"}
```ts [vite.config.ts]
import { vitehub } from 'vite-hub'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      // On Node, counts stay in memory. Turn on shared KV to share them.
      rateLimit: true,
    }),
  ],
})
```
:::

```ts [server/api/upload.post.ts]
import { defineEventHandler } from 'h3'
import { requireRateLimit } from 'vite-hub/rate-limit'

// 2 requests a minute for each client.
// The third gets a 429 error.
export default defineEventHandler(async (event) => {
  await requireRateLimit(event, 'image-upload', {
    limit: 2,
    window: '1m',
  })
  return { ok: true }
})
```

```ts [server/api/messages.post.ts]
import { defineEventHandler, type H3Event } from 'h3'
import { withAuth } from 'vite-hub/auth/server'
import { requireRateLimit } from 'vite-hub/rate-limit'

// Count per signed-in user, not per address
export default defineEventHandler(
  withAuth(async (event: H3Event, { user }) => {
    await requireRateLimit(event, 'send-message', {
      key: user.id,
      limit: 10,
      window: '1m',
    })
    return { ok: true }
  }),
)
```

```ts [server/api/search.get.ts]
import { defineEventHandler } from 'h3'
import { createRateLimiter } from 'vite-hub/rate-limit'
import {
  memoryRateLimitDriver,
} from 'vite-hub/rate-limit/drivers/memory'

const limiter = createRateLimiter({
  driver: memoryRateLimitDriver(),
  limit: 30,
  window: '1m',
})

// Read the result and answer your own way
export default defineEventHandler(async () => {
  const result = await limiter.consume({ key: 'all' })
  if (!result.allowed) return { busy: true }
  return { results: [] }
})
```
::

## Pick it when

Pick Rate Limit for atomic request caps. Pick KV for settings or locks, not read-then-write counters.

::product-features
  :::product-feature-item{title="Guard routes or read decisions" icon="i-lucide-shield-alert" to="/docs/rate-limit/server-api#require-a-managed-rate-limit"}
  `requireRateLimit()` stops extra calls with 429. Pass `key` per user, or call `checkRateLimit()` to decide without throwing.
  :::

  :::product-feature-item{title="Node, Docker, Cloudflare, or Vercel" icon="i-lucide-server" to="/docs/rate-limit/hosts#deploy-to-cloudflare"}
  Node counts in memory; add Redis or Postgres KV to share counts. Vercel needs Upstash Redis. No Netlify or Deno.
  :::

  :::product-feature-item{title="Inspect limits before deploy" icon="i-lucide-file-search" to="/docs/rate-limit/hosts#inspect-generated-guarantees"}
  The build writes `.vitehub/rate-limit/manifest.json` listing each limit, provider, window, and guarantee.
  :::

  :::product-feature-item{title="Know memory and Cloudflare limits" icon="i-lucide-info" to="/docs/rate-limit/limits-and-errors#limitations"}
  Memory resets on restart. Cloudflare covers 10s and 1m, best-effort, no `Retry-After` or refunds. Longer windows need Upstash KV.
  :::
::

## Next

- [Add your first rate limit](/docs/rate-limit/get-started)
- [Read the Rate Limit server API](/docs/rate-limit/server-api)

::agent-only{skill="rate-limit"}
Use Rate Limit to guard an action with an atomic counter and a defined window. Put identity derivation in the caller or Agent Capability.

Choose a driver whose guarantees match the action. Memory is local to one process. On Node, the `kv` driver shares counts when KV uses Redis or Postgres; read the boot line that names the driver. Inspect `.vitehub/rate-limit/manifest.json` before a production deploy. Do not replace a Rate Limit with a KV read followed by a write.

Prove allowed, rejected, reset, and provider failure behavior. Check the resolved window and enforcement mode in generated inspection state.
::
