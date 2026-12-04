---
title: KV
layout: landing
navigation.title: Overview
description: Save small values such as settings under a key, and read them from any server route.
navigation.order: 1
icon: i-lucide-database-zap
---

::product-hero{headline="Save a setting and read it from any route." tagline="Call `kv.set()` and `kv.get()` in any route. Use local files in dev, your host's store in production." hosts="Node, Docker, Cloudflare, Vercel, Netlify, Deno"}
  :landing-demo{name="kv"}
::

::code-tree{feature="kv"}
:::framework{name="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    host: 'node',
    // Node supports shared stores and local files
    kv: true,
  },
})
```
:::
:::framework{name="Nitro"}
```ts [vite.config.ts]
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      host: 'node',
      // Node supports shared stores and local files
      kv: true,
    }),
    nitro(),
  ],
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
      host: 'node',
      // Node supports shared stores and local files
      kv: true,
    }),
  ],
})
```
:::
```ts [server/api/settings.get.ts]
import { defineEventHandler } from 'nitro/h3'
import { kv } from 'vite-hub/kv'

// Read the value saved under "settings"
export default defineEventHandler(async () => {
  const [error, settings] = await kv.get('settings')
  if (error) throw error
  return Response.json(settings)
})
```

```ts [server/api/settings.put.ts]
import { defineEventHandler, readBody } from 'nitro/h3'
import { kv } from 'vite-hub/kv'

// Save the request body under "settings"
export default defineEventHandler(async (event) => {
  const settings = await readBody(event)
  const [error] = await kv.set('settings', settings)
  if (error) throw error
  return { ok: true }
})
```

```ts [server/api/settings.delete.ts]
import { defineEventHandler } from 'nitro/h3'
import { kv } from 'vite-hub/kv'

// Remove the key and its value
export default defineEventHandler(async () => {
  const [error] = await kv.delete('settings')
  if (error) throw error
  return { ok: true }
})
```
::

## Pick it when

Pick KV for flags, settings, or cursors read by key. Pick Database for tables, joins, and queries, or Rate Limit for atomic request caps.

::product-features
  :::product-feature-item{title="Check runtime errors without try/catch" icon="i-lucide-code-2" to="/docs/kv/limits-and-errors"}
  Runtime errors return `[error, value]` with `code`, `why`, and `fix`. Configuration errors throw. Missing keys return `null`.
  :::

  :::product-feature-item{title="Keep stores apart" icon="i-lucide-layers" to="/docs/kv/configure#configuration-options"}
  Declare named stores in your config and open one with `kv.store(name)`.
  :::

  :::product-feature-item{title="Same routes across stores" icon="i-lucide-server" to="/docs/kv/configure#providers"}
  Routes stay unchanged across local files, Cloudflare, Deno, Redis, Postgres, and Upstash.
  :::

  :::product-feature-item{title="Lock a job" icon="i-lucide-lock" to="/docs/kv/server-api#locks"}
  Use `kv.lock()` with a `ttl` longer than the job. Locks never renew. Cloudflare and Deno KV return `KV_UNSUPPORTED_OPERATION`.
  :::
::

## Next

- [Save a value](/docs/kv/get-started)
- [Read the server API](/docs/kv/server-api)
- [Compare hosts](/docs/kv/hosts)

::agent-only
Use KV for small values addressed by a key, such as flags, cursors, short-lived state, or counters that do not require relational queries.

Turn KV on with `vitehub add kv`. Where the host needs an explicit driver, such as Upstash on Netlify, pass it with `--option kv.driver=<driver>`. Keep key names and serialization in application code. KV operations are not a substitute for atomic Rate Limit enforcement or relational transactions.

Read or write many keys with `kv.getMany(keys)` and `kv.setMany([{ key, value }])`, not a loop of `get()` or `set()`. `setMany()` is not atomic. To stop two servers from running the same job, use `kv.lock(key, { ttl }).run(fn)` and return when `acquired` is `false`. The `redis`, `database`, and `upstash` drivers lock across servers. The local `fs-lite` driver locks across the processes of one host only. Cloudflare KV and Deno KV return `KV_UNSUPPORTED_OPERATION`. For work that must renew its hold, use a Database lease.

Prove put, get, list with a prefix, and delete. Restart local storage or query the hosted provider to confirm the durability you need.
::
