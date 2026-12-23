---
title: Rate Limit hosts
description: Compare what each Rate Limit driver supports, share counts through KV on every host, and count Rate Limits in a Durable Object on Cloudflare.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

## Compare the drivers

This table lists what each driver supports. `useRateLimit(name).capabilities` reports the same flags in code, and a custom driver for `createRateLimiter()` lists its `algorithms`. A policy with an `algorithm` that the driver cannot count fails when the Rate Limit starts with `RATE_LIMIT_ALGORITHM_UNSUPPORTED` and the reason. A build with a static policy fails the same way. An operation that the driver cannot run returns `RATE_LIMIT_OPERATION_UNSUPPORTED`. A test checks the table against the drivers.

| Capability | Memory | KV | Durable Object | Cloudflare binding |
| --- | --- | --- | --- | --- |
| `cost` | Yes | Yes. One `increment` adds the cost. | Yes | Yes. The cost is the `delta` of `limit()`. |
| `exactCost` | Yes | Yes | Yes | No. A call can pass the limit by up to its cost. |
| `fixed-window` | Yes | Yes | Yes | Yes. Only `10s` and `1m` windows. |
| `peek` | Yes | Yes | Yes | No. The binding has only `limit()`, which consumes a token. |
| `refund` | Yes | Yes | Yes | No. The binding cannot give back a request. |
| `reset` | Yes | Yes | Yes | No. The binding cannot delete a counter. |
| `sliding-window` | Yes. Exact. | Yes. An estimate from two counters. | Yes. Exact. | No. The binding counts its own windows and has no sliding option. |
| `token-bucket` | Yes | No. KV has only an atomic `increment`, so two requests could spend the same token. | No. It keeps no token count. | No. The binding counts its own windows and has no token bucket. |

## Inspect generated guarantees

ViteHub writes `.vitehub/rate-limit/manifest.json` at config time for agents and tools to inspect, and refreshes it at build start after KV selects its driver. Application code keeps using the guard. With the `kv` driver, the manifest reports the effective driver in `driver`, and the guarantees: shared KV drivers report `kv`, while stores such as `fs-lite` report the process-local `memory` fallback.

The manifest records `enforcement`, counter `scope`, `rejectedAttempts`, and supported `windows` when the driver limits them, and the same `capabilities` flags as the table above. It does not repeat the optional response metadata. `vitehub inspect definitions` and the Console show the same guarantee in the `Counter` field of each Rate Limit, such as `kv, strict, one counter that every instance shares`.

```json [.vitehub/rate-limit/manifest.json]
{
  "schemaVersion": 4,
  "rateLimits": [
    {
      "name": "image-upload",
      "driver": "durable-object",
      "enforcement": "strict",
      "rejectedAttempts": "counted",
      "scope": "global",
      "capabilities": {
        "cost": true,
        "exactCost": true,
        "fixed-window": true,
        "peek": true,
        "refund": true,
        "reset": true,
        "sliding-window": true,
        "token-bucket": false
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

Builds counting in memory warn, and fail with `RATE_LIMIT_MEMORY_STRICT_UNSUPPORTED` if any Rate Limit uses `enforcement: 'strict'`. Set `rateLimit: { driver: 'memory' }` to stay in memory even with KV enabled. Explicit `rateLimit: { driver: 'kv' }` requires a shared KV store (failing with `RATE_LIMIT_KV_STORE_UNSUPPORTED` on `fs-lite` or `VITE_HUB_R0144` without KV), works on every host, and still uses memory in `vite dev`. Without ViteHub, pass any KV store to [`kvRateLimitDriver()`](/docs/rate-limit/server-api#use-a-direct-driver). See [KV limits](/docs/rate-limit/limits-and-errors#kv-limits).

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

With the `cloudflare` host, every Rate Limit counts in one Durable Object, `ViteHubRateLimit`, with the default `durable-object` driver. You do not need KV or any other store. The counter is exact and global: every Worker isolate and every location shares it, so the manifest reports `enforcement: 'strict'` and `scope: 'global'`. Every window works, `decision.refund()` gives back a request, and `peekRateLimit()` and `resetRateLimit()` read and reset the counter from any isolate.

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

The build adds the `VITEHUB_RATE_LIMIT` Durable Object binding, a SQLite migration with the tag `vitehub-rate-limit-v1`, and the export of the `ViteHubRateLimit` class from the Worker entry. `vitehub inspect resources` lists the Durable Object. Each Rate Limit ID and client key has its own object, so different keys do not wait for each other. Each check is one Durable Object request, which Cloudflare bills. The object deletes a counter when its window ends.

The exact count has a cost. Each object lives in one Cloudflare location, so every check is a round trip from the Worker to that location, and a user far from it waits longer. One object also handles a limited number of requests each second. A hot key, such as the IP address of a shared NAT or a large office, sends all of its checks to one object and can reach that cap. For a hot key, or when each check must be fast, use `driver: 'kv'` or `driver: 'cloudflare-binding'`; the binding trades exact counts for local checks.

The Durable Object counts fixed windows by default and supports exact sliding windows with `algorithm: 'sliding-window'`. Rejected requests count in `used` but do not hold a slot, like the [`kv` driver](/docs/rate-limit/limits-and-errors#kv-limits). ViteHub sets the namespace to the deployment name and ignores `rateLimit.namespace`. The deployment name comes from `name`, `WRANGLER_CI_OVERRIDE_NAME`, the `package.json` name, or the project directory, in that order.

### Use the Workers Rate Limiting binding

Set `rateLimit: { driver: 'cloudflare-binding' }` to count `10s` and `1m` windows in the [Workers Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) instead. The binding costs no Durable Object request, but it is best-effort. It checks a local cached count and shares updates asynchronously within each location, so the manifest reports `scope: 'location'`, and calls can pass the limit. It returns no portable quota metadata, so its `429` has no `Retry-After` header, it cannot give back a request, and the Console cannot read or reset it. A policy with `enforcement: 'strict'` and a `10s` or `1m` window fails the build with `RATE_LIMIT_R0015`. A Rate Limit with another window still counts in the Durable Object.

Cloudflare shares binding counters between Workers with the same namespace in one account. So give staging, production, and each separate Worker a unique deployment name.

### Count every window in KV

Set `rateLimit: { driver: 'kv' }` to count every window in the default KV store instead, for example to share counters with a Vercel or Node deployment of the same app. The build then writes no Durable Object and no binding. The store needs a shared atomic `increment`: `kv: { driver: 'upstash' }`, `kv: { driver: 'redis' }`, or `kv: { driver: 'database' }` with a Postgres Database.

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

The deployment name separates the counters. The manifest reports `driver: 'kv'`, `enforcement: 'strict'`, and `scope: 'global'`. Cloudflare KV has no atomic `increment`, so a Cloudflare KV store fails the build with `RATE_LIMIT_KV_STORE_UNSUPPORTED`.

Inspect the generated `wrangler.json` entries and test the deployed Worker. A Node script cannot reach a request-scoped Cloudflare binding.

## Deploy to Netlify and Deno

Netlify and Deno have no default Rate Limit driver. With `rateLimit: true` or `driver: 'auto'`, the production build fails with `INTERNAL_R0002` in `vitehub()`. The standalone Rate Limit plugin reports `RATE_LIMIT_B0002` on Netlify and `RATE_LIMIT_B0003` on Deno.

To share counters across instances, set `rateLimit: { driver: 'kv' }` and use `upstash`, `redis`, or a Postgres `database` as the default KV store. On Deno, the default `deno-kv` store lacks an atomic `increment`, so the build fails with `RATE_LIMIT_KV_STORE_UNSUPPORTED`.

For best-effort limits in one process, set `rateLimit: { driver: 'memory' }`. Each process keeps its own count.
