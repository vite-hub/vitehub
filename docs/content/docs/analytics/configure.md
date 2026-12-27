---
title: Analytics configuration
description: Choose a storage driver, configure retention, toggle automatic page views, test remote drivers in dev, and write a custom driver module.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Configuration options

Set `analytics: true` for the defaults, or pass an options object.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    analytics: {
      driver: 'database',
      retention: '365d',
      pageviews: true,
      remote: false,
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      analytics: {
        driver: 'database',
        retention: '365d',
        pageviews: true,
        remote: false,
      },
    }),
  ],
})
```
:::
::

| Option | Type | Default | Behavior |
| --- | --- | --- | --- |
| `driver` | `'database' \| 'kv' \| 'cloudflare' \| 'plausible' \| 'posthog' \| 'umami' \| './path' \| '../path'` | `'database'` | Where events are stored or sent. A path starting with `./` or `../` loads your own driver module. |
| `retention` | `Duration` | `'365d'` for `database`, `'90d'` for `kv` | How long `database` and `kv` keep events, as a duration string such as `'30d'` or `'90d'`. Ignored by `cloudflare`, `plausible`, `posthog`, `umami`, and custom driver modules. |
| `pageviews` | `boolean` | `true` | Record a `pageview` when a page opens and when its pathname changes. Set `false` so only `track()` records events. |
| `remote` | `boolean` | `false` | When `true`, `vite dev` sends events to the hosted driver (`cloudflare`, `plausible`, `posthog`, or `umami`) instead of keeping them in memory. Builds ignore this option. |

Omitting `analytics`, or setting `analytics: false`, keeps Analytics off. Passing an unknown `driver` throws [`ANALYTICS_DRIVER_UNKNOWN`](/docs/analytics/diagnostics/analytics_driver_unknown). Passing an invalid `retention` string throws `RUNTIME_DURATION_INVALID`.

## Choose a driver

### Database (default)

Stores events in the app's default [Database](/docs/database) (SQLite, D1, libSQL, or Postgres) using two tables: `vitehub_analytics_events` and `vitehub_analytics_salts`.

- Setting `analytics: true` or `driver: 'database'` turns on `database` automatically when `database` is unset.
- If you also set `database: false`, `vitehub()` throws [`VITE_HUB_ANALYTICS_STORE_OFF`](/docs/development/diagnostics/vite_hub_analytics_store_off).
- Run `vitehub database generate` and `vitehub database migrate` after enabling Analytics so both tables exist.
- Supports all read operations (`query`, `funnel`), daily salt rotation, user deletion cleanup, and retention cleanup.

### KV

Stores events in the app's default [KV](/docs/kv) store under the `vitehub:analytics:` key prefix.

- Setting `driver: 'kv'` turns on `kv` automatically when `kv` is unset.
- If you also set `kv: false`, `vitehub()` throws [`VITE_HUB_ANALYTICS_STORE_OFF`](/docs/development/diagnostics/vite_hub_analytics_store_off).
- Each call to `analytics.track()` writes one event in its own batch. The driver groups bulk writes by UTC day and user. Anonymous batches use `vitehub:analytics:event:<day>:<uuid>`. Signed-in batches use `vitehub:analytics:user:<day>:<uuid>`. No key contains the user ID.
- More than one hour after a UTC day ends, the first read combines its anonymous batches into `vitehub:analytics:day:<day>`. The original keys stay until expiry. If the combined value is too large (over 64 KiB on Deno KV), reads keep using the originals.
- Queries and funnels share a limit of 2,000 keys per read across the whole range. This counts all signed-in batches, including those whose IDs were cleared, plus anonymous batches until one hour after their UTC day ends. For example, 75 signed-in `track()` calls a day for 30 days need 2,250 keys. Above this limit the read returns [`ANALYTICS_RANGE_TOO_LARGE`](/docs/analytics/diagnostics/analytics_range_too_large).
- Deleting a user scans only signed-in batches and clears the ID on matching events. Stop tracking the user and await pending writes before deleting the account. On eventually consistent stores, deletion can still miss writes that are not visible yet. Use Database if you need immediate deletion.
- Every query loads the events in its range into memory. Cloudflare allows 1,000 KV operations per request. Long queries or deletions can exceed that limit. Use `database` for busy sites or long reporting periods.

### Cloudflare

Writes events to Cloudflare Workers Analytics Engine (a time-series store bound to a Worker) and queries them back through its SQL API. This driver works only on the Cloudflare host.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    analytics: {
      driver: 'cloudflare',
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      analytics: {
        driver: 'cloudflare',
      },
    }),
  ],
})
```
:::
::

ViteHub adds the `ANALYTICS` binding to your Worker with the dataset `<package.json name>_analytics`. To use another dataset, declare `nitro.cloudflare.wrangler.analytics_engine_datasets: [{ binding: 'ANALYTICS', dataset: '...' }]`.

When `driver: 'cloudflare'` is active (in production builds, or in `vite dev` with `remote: true`), ViteHub registers these Server Env variables. The `ANALYTICS` binding and both variables are required:

| Variable | Secret | Required | Description |
| --- | --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | No | Yes | Cloudflare account ID whose Analytics Engine keeps the events. |
| `CLOUDFLARE_API_TOKEN` | Yes | Yes | Cloudflare API token with the **Account Analytics: Read** permission. |

Cloudflare answers `query()` and `funnel()`. See [Cloudflare Analytics Engine](/docs/analytics/hosts#cloudflare-analytics-engine) for retention, read delay, sampling, and query limits.

### Plausible

Sends events from your server to Plausible and optionally queries them back with the Plausible Stats API.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    analytics: {
      driver: 'plausible',
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      analytics: {
        driver: 'plausible',
      },
    }),
  ],
})
```
:::
::

When `driver: 'plausible'` is active (in production builds, or in `vite dev` with `remote: true`), ViteHub registers these Server Env variables:

| Variable | Secret | Required for | Description |
| --- | --- | --- | --- |
| `PLAUSIBLE_DOMAIN` | No | Writes and reads | Required. Site domain in Plausible, such as `shop.example`. |
| `PLAUSIBLE_API_KEY` | Yes | Reads | Optional. Stats API key for `query()`. Plausible Cloud sells the Stats API with its Business plan; Community Edition includes it. |
| `PLAUSIBLE_HOST` | No | Optional | URL of your own Plausible server. Defaults to `https://plausible.io`. |

If `PLAUSIBLE_API_KEY` is not set, Analytics still records events, and `query()` returns [`ANALYTICS_OPERATION_UNSUPPORTED`](/docs/analytics/diagnostics/analytics_operation_unsupported). Set the site time zone in Plausible to UTC because ViteHub time steps are in UTC. See [Plausible](/docs/analytics/hosts#plausible) for supported queries and limits.

### PostHog

Sends events from your server to PostHog and optionally queries them back with HogQL.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    analytics: {
      driver: 'posthog',
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      analytics: {
        driver: 'posthog',
      },
    }),
  ],
})
```
:::
::

When `driver: 'posthog'` is active (in production builds, or in `vite dev` with `remote: true`), ViteHub registers these Server Env variables:

| Variable | Secret | Required for | Description |
| --- | --- | --- | --- |
| `POSTHOG_API_KEY` | Yes | Writes | Project API key (starts with `phc_`) used to send events to `/batch/`. |
| `POSTHOG_PERSONAL_API_KEY` | Yes | Reads | Personal API key with the **Query Read** scope, used for `query()` and `funnel()`. |
| `POSTHOG_PROJECT_ID` | No | Reads | Numeric PostHog project ID from your project settings. |
| `POSTHOG_HOST` | No | Optional | PostHog login host, such as `https://eu.posthog.com`. Defaults to `https://us.posthog.com`. |

If `POSTHOG_PERSONAL_API_KEY` or `POSTHOG_PROJECT_ID` is not set, Analytics still records events, and `query()` and `funnel()` return [`ANALYTICS_OPERATION_UNSUPPORTED`](/docs/analytics/diagnostics/analytics_operation_unsupported). See [PostHog keys and scopes](/docs/analytics/hosts#posthog-keys-and-scopes) for details.

### Umami

Sends events from your server to Umami and optionally queries them back with the Umami API.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    analytics: {
      driver: 'umami',
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      analytics: {
        driver: 'umami',
      },
    }),
  ],
})
```
:::
::

When `driver: 'umami'` is active (in production builds, or in `vite dev` with `remote: true`), ViteHub registers these Server Env variables:

| Variable | Secret | Required for | Description |
| --- | --- | --- | --- |
| `UMAMI_WEBSITE_ID` | No | Writes and reads | Required. Website ID in Umami. |
| `UMAMI_API_KEY` | Yes | Reads | Optional. API key for `query()`. |
| `UMAMI_HOST` | No | Optional | URL of your own Umami server. Without it, ViteHub uses Umami Cloud. |

If `UMAMI_API_KEY` is not set, Analytics still records events, and `query()` returns [`ANALYTICS_OPERATION_UNSUPPORTED`](/docs/analytics/diagnostics/analytics_operation_unsupported). See [Umami](/docs/analytics/hosts#umami) for supported queries and limits.

## Retention

`retention` accepts a duration string such as `'30d'`, `'90d'`, or `'365d'`.

- **`database`** (default `'365d'`): On the first event of a new UTC day, the driver creates that day's salt, deletes previous days' salts, and excludes events older than the start of that UTC day minus `retention` from queries and funnels. It deletes up to 1,000 expired events at a time. Each write continues cleanup until no expired events remain. If writes stop, expired rows can stay in storage until writes resume.
- **`kv`** (default `'90d'`): Each event key and compacted day key is written with an expiration time (`expiresAt`) set to the end of its UTC day plus `retention`. Daily salt keys expire after 2 days.
- **`cloudflare`, `plausible`, `posthog`, `umami`, and custom drivers**: `retention` is ignored. Cloudflare Analytics Engine keeps events for 3 months. Plausible, PostHog, and Umami manage retention in their own settings.

## Page views

By default (`pageviews: true`), ViteHub records a `pageview` event whenever a page opens and whenever `location.pathname` changes:

- In **Nuxt**, ViteHub registers a client-only Nuxt plugin that calls `trackPageviews()`.
- In **Vite apps with `index.html`**, ViteHub injects a `<script type="module">` tag into `<head>` that calls `trackPageviews()`.

Set `pageviews: false` to disable both injections. Calls to `track()` in the browser and `analytics.track()` on the server still work. See [Client](/docs/analytics/client) for frameworks that do not use `index.html`.

## Local development and `remote`

- With `driver: 'database'` or `driver: 'kv'`, `vite dev` writes to your app's local Database or KV store. Your own driver module also runs in `vite dev`.
- With a hosted driver (`cloudflare`, `plausible`, `posthog`, or `umami`), `vite dev` uses the in-memory driver instead, keeping up to 10,000 events in process memory and requiring no provider keys or bindings.
- Set `remote: true` to send the events of `vite dev` to the hosted driver as well. Production builds always use the configured `driver` and ignore `remote`.

## Use your own driver module

To send events to another destination or customize storage, set `driver` to a path starting with `./` or `../`, resolved from the project root:

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    analytics: {
      driver: './server/my-analytics.ts',
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [
    vitehub({
      analytics: {
        driver: './server/my-analytics.ts',
      },
    }),
  ],
})
```
:::
::

The module must default-export a factory function `(env) => AnalyticsDriver`. ViteHub calls the factory lazily on the first event or read with the server environment variables (`process.env`, active Cloudflare bindings, and test env values).

```ts [server/my-analytics.ts]
import type { AnalyticsClient, AnalyticsDriver } from 'vite-hub/analytics'

export default function createMyDriver(env: Readonly<Record<string, unknown>>): AnalyticsDriver {
  const endpoint = String(env.MY_ANALYTICS_URL ?? '')
  const secret = String(env.MY_ANALYTICS_SECRET ?? '')

  return {
    name: 'my-analytics',
    async write(events, client?: AnalyticsClient) {
      const response = await fetch(`${endpoint}/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ events, client }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
    },
    async salt(day) {
      return `${secret}:${day}`
    },
  }
}
```

| Method | Required | Behavior |
| --- | --- | --- |
| `name` | Yes | Driver name used in error messages and logs. |
| `write(events, client?)` | Yes | Persist a batch of `AnalyticsEvent` objects. When a request caused the events, `client` is `{ address, userAgent, host }` (`AnalyticsClient`) for platforms that tell visitors apart themselves. Throw on failure. |
| `salt(day)` | Yes | Return the hashing secret for a UTC day string (`YYYY-MM-DD`). |
| `query(query)` | No | Run a `ResolvedAnalyticsQuery` and return `AnalyticsRow[]`. ViteHub fills missing zero-count steps when `every` is set. Omit for write-only drivers. |
| `funnel(query)` | No | Return `AnalyticsFunnelStep[]` for `{ since, until, steps }`. |
| `deleteUser(user)` | No | Clear a deleted user ID from stored events when ViteHub Auth deletes that account. |

If a driver omits `query` or `funnel`, calling that method returns [`ANALYTICS_OPERATION_UNSUPPORTED`](/docs/analytics/diagnostics/analytics_operation_unsupported).

## Integration with Auth

When [Auth](/docs/auth) is enabled in the same app:

- The browser collection route reads the session only when the incoming request carries a `Cookie` header, and sets `user` to the signed-in user's ID.
- When Auth deletes a user account, ViteHub calls `driver.deleteUser(userId)` to set `user` to `null` on that user's events while keeping event counts intact. This runs on `database`, `kv`, and `memory`. `cloudflare`, `plausible`, `posthog`, and `umami` do not implement `deleteUser` (`plausible` and `umami` do not receive the user ID).
