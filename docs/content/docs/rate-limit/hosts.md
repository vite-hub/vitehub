---
title: Rate Limit hosts
description: Inspect the generated Rate Limit manifest, share counts across instances through KV on every host, and deploy managed Rate Limits to Cloudflare.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Inspect generated guarantees

ViteHub writes `.vitehub/rate-limit/manifest.json` at config time for agents and tools to inspect, and refreshes it at build start after KV selects its driver. Application code keeps using the guard. With the `kv` driver, the manifest reports the effective driver in `provider`, and the guarantees: shared KV drivers report `kv`, while stores such as `fs-lite` report the process-local `memory` fallback.

The manifest records `enforcement`, counter `scope`, `rejectedAttempts`, and supported `windows`. It does not repeat the optional response metadata. `vitehub inspect definitions` and the Console show the same guarantee in the `Counter` field of each Rate Limit, such as `kv, strict, one counter that every instance shares`.

```json [.vitehub/rate-limit/manifest.json]
{
  "schemaVersion": 2,
  "rateLimits": [
    {
      "name": "image-upload",
      "provider": "cloudflare",
      "capabilities": {
        "enforcement": "best-effort",
        "rejectedAttempts": "unknown",
        "scope": "location",
        "windows": [10000, 60000]
      }
    }
  ]
}
```

## Share counts on Node

On the `node` host, Rate Limit counts in memory by default, so each server process allows the full limit. Turn on [KV](/docs/kv) and the build selects the `kv` driver instead: each request runs one atomic `increment` on a KV key for the Rate Limit ID, the window length, the client key, and the window start. Every instance that uses the same Redis server or Postgres Database shares the count.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'node', kv: true, rateLimit: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'node', kv: true, rateLimit: true })],
})
```
:::
::

KV selects its driver at build time: `database` with a Postgres Default Database, else `fs-lite`. To use Redis, set `kv: { driver: 'redis' }` and supply `REDIS_URL` to each server process. Setting `REDIS_URL` alone does not change an inferred store. Rate Limit asks KV at boot and prints its choice:

```txt
[vitehub] Rate Limit counts in the KV store "default" (redis). Every server process that uses this store shares the counts.
```

`fs-lite` has no shared atomic increment. When ViteHub selected `kv` because KV is on, Rate Limit then counts in memory and prints a warning:

```txt
[vitehub] Rate Limit counts in the memory of this process, because the KV store "default" uses fs-lite, which has no shared atomic increment. Each server process allows the full limit. Configure a Redis KV store or use a Postgres Database to share the counts.
```

A build that counts in memory also prints a warning, and fails with `RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED` when a Rate Limit sets `enforcement: 'strict'`. Set `rateLimit: { driver: 'memory' }` to keep memory counts with KV on. An explicit `rateLimit: { driver: 'kv' }` asks for shared counts, so the build fails with `RATE_LIMIT_KV_STORE_UNSUPPORTED` when the KV store cannot share them, for example on `fs-lite`. `vite dev` still counts in memory. `driver: 'kv'` works on every host. It fails the config with `VITE_HUB_R0144` when the app has no KV store. Without ViteHub, use [`kvRateLimitDriver()`](/docs/rate-limit/server-api#use-a-direct-driver) with any KV store. The `kv` driver counts rejected requests too, see [KV limits](/docs/rate-limit/limits-and-errors#kv-limits).

## Deploy to Vercel

Vercel has no Rate Limit service, and each request can run in another function instance. So on the `vercel` host, `rateLimit: true` turns on [KV](/docs/kv) and counts in its default store, which is Upstash Redis on Vercel. Each request runs one atomic `increment`, and every function instance shares the count.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'vercel', rateLimit: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'vercel', rateLimit: true })],
})
```
:::
::

Run `vitehub add rateLimit` to install the packages. For manual setup with the default driver, install `@vite-hub/rate-limit`, `@vite-hub/kv`, and `@upstash/redis`.

Connect an Upstash Redis store to the Vercel project. Vercel then sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and KV reads them at runtime. When they are missing, the first Rate Limit check fails with [`KV_MISSING_ENV`](/docs/kv/diagnostics/kv_missing_env). To use a Redis at `REDIS_URL` instead, set `kv: { driver: 'redis' }` and omit `@upstash/redis`. `kv: false` with `rateLimit: true` fails the build with `VITE_HUB_R0144`. Set `rateLimit: { driver: 'memory' }` only when the counts of one function instance are enough.

Prerendered requests do not consume quota from KV-backed Rate Limits. Deployed functions still require the shared store.

## Deploy to Cloudflare

With the `cloudflare` host, ViteHub uses the Cloudflare driver and sets the namespace to the deployment name. It ignores `rateLimit.namespace`. Cloudflare shares counters between Workers with the same namespace in one account. So give staging, production, and each separate Worker a unique deployment name.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', name: 'acme-image-service-production', rateLimit: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare', name: 'acme-image-service-production', rateLimit: true })],
})
```
:::
::

The deployment name comes from `name`, `WRANGLER_CI_OVERRIDE_NAME`, the `package.json` name, or the project directory, in that order.

The Workers Rate Limiting binding is best-effort and has only 10-second and 60-second windows. It checks a local cached count and shares updates asynchronously within each location, so the manifest reports `scope: 'location'`. Calls can pass the limit ([cloudflare/developer-platform#123](https://github.com/cloudflare/developer-platform/issues/123)). It returns no portable quota metadata, so its `429` has no `Retry-After` header, and it cannot give back a request. A policy with `enforcement: 'strict'` and a `10s` or `1m` window fails the build with `RATE_LIMIT_R0015`. To enforce a limit, [count every window in KV](#count-every-window-in-kv).

### Windows longer than one minute

A Rate Limit with another window, such as `'1h'` or `'1d'`, counts in the default KV store instead of a Cloudflare binding. KV needs a shared atomic `increment`, which Cloudflare KV does not have, so use Upstash:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', kv: { driver: 'upstash' }, rateLimit: true },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare', kv: { driver: 'upstash' }, rateLimit: true })],
})
```
:::
::

The guard call does not change. The manifest reports `provider: 'kv'` for these Rate Limits, and they support `peekRateLimit()`, `resetRateLimit()`, and `decision.refund()`. The deployment name separates counters even when deployments use the same KV store. Without such a KV store, the build fails with `RATE_LIMIT_R0016`. Read [KV limits](/docs/rate-limit/limits-and-errors#kv-limits) for how the `kv` driver counts.

### Count every window in KV

Set `rateLimit: { driver: 'kv' }` to count every window in the default KV store, `10s` and `1m` included. The build then writes no Cloudflare Rate Limiting binding. Each request runs one atomic `increment`, so every Worker isolate shares one counter, and `enforcement: 'strict'` works with every window. The store needs a shared atomic `increment`: `kv: { driver: 'upstash' }`, `kv: { driver: 'redis' }`, or `kv: { driver: 'database' }` with a Postgres Database.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { host: 'cloudflare', kv: { driver: 'upstash' }, rateLimit: { driver: 'kv' } },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ host: 'cloudflare', kv: { driver: 'upstash' }, rateLimit: { driver: 'kv' } })],
})
```
:::
::

The deployment name separates the counters, and counters of windows longer than one minute keep their keys. The manifest reports `provider: 'kv'`, `enforcement: 'strict'`, and `scope: 'global'`. Cloudflare KV has no atomic `increment`, so a Cloudflare KV store fails the build with `RATE_LIMIT_KV_STORE_UNSUPPORTED`.

Inspect the generated `wrangler.json` entries and test the deployed Worker. A Node script cannot check a request-scoped Cloudflare binding.
