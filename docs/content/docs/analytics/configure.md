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
| `driver` | `'database' \| 'kv' \| 'posthog' \| './path' \| '../path'` | `'database'` | Where events are stored or sent. A path starting with `./` or `../` loads your own driver module. |
| `retention` | `Duration` | `'365d'` for `database`, `'90d'` for `kv` | How long `database` and `kv` keep events, as a duration string such as `'30d'` or `'90d'`. Ignored by `posthog` and custom driver modules. |
| `pageviews` | `boolean` | `true` | Record a `pageview` when a page opens and when its pathname changes. Set `false` so only `track()` records events. |
| `remote` | `boolean` | `false` | When `true`, `vite dev` sends events to PostHog instead of keeping them in memory. Builds ignore this option. |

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
- Each write groups events by UTC day and user. Each group gets its own key (`vitehub:analytics:event:<day>:<uuid>`) so concurrent servers never overwrite each other.
- If no event has a user ID, the first read more than 1 hour after a UTC day ends joins the keys into a single `vitehub:analytics:day:<day>` key. Later reads load only that key. Days with user IDs always read the individual keys so a concurrent read cannot restore a deleted ID. The individual keys stay until they expire. When the store refuses the joined key, reads keep using the event keys. Deno KV does this for a day over 64 KiB, which is a few hundred events.
- Best suited for low-traffic sites: every query loads the events in its time range. For the current UTC day and the first hour after midnight, a read of more than 2,000 uncached keys fails with [`ANALYTICS_RANGE_TOO_LARGE`](/docs/analytics/diagnostics/analytics_range_too_large). On Cloudflare, long queries over days with signed-in users can exceed the limit of 1,000 KV operations per request even below 2,000 events a day. Use `database` for these queries.
- Deleting a user reads every kept event key and clears the ID on that user's events. On eventually consistent stores, deletion can miss recent writes that are still invisible. Use Database if you need immediate deletion. Cloudflare allows 1,000 KV operations per request, so use `database` there when signed-in visitors send many events.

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

When `driver: 'posthog'` is active (in production builds, or in `vite dev` with `remote: true`), ViteHub registers four Server Env variables:

| Variable | Secret | Required for | Description |
| --- | --- | --- | --- |
| `POSTHOG_API_KEY` | Yes | Writes | Project API key (starts with `phc_`) used to send events to `/batch/`. |
| `POSTHOG_PERSONAL_API_KEY` | Yes | Reads | Personal API key with the **Query Read** scope, used for `query()` and `funnel()`. |
| `POSTHOG_PROJECT_ID` | No | Reads | Numeric PostHog project ID from your project settings. |
| `POSTHOG_HOST` | No | Optional | PostHog login host, such as `https://eu.posthog.com`. Defaults to `https://us.posthog.com`. |

If `POSTHOG_PERSONAL_API_KEY` or `POSTHOG_PROJECT_ID` is not set, Analytics still records events, and `query()` and `funnel()` return [`ANALYTICS_OPERATION_UNSUPPORTED`](/docs/analytics/diagnostics/analytics_operation_unsupported). See [PostHog keys and scopes](/docs/analytics/hosts#posthog-keys-and-scopes) for details.

## Retention

`retention` accepts a duration string such as `'30d'`, `'90d'`, or `'365d'`.

- **`database`** (default `'365d'`): On the first event of a new UTC day, the driver creates that day's salt, deletes previous days' salts, and deletes events with timestamps earlier than the start of that UTC day minus `retention`.
- **`kv`** (default `'90d'`): Each event key and compacted day key is written with an expiration time (`expiresAt`) set to the end of its UTC day plus `retention`. Daily salt keys expire after 2 days.
- **`posthog` and custom drivers**: `retention` is not passed to these drivers. PostHog manages retention in your PostHog project settings.

## Page views

By default (`pageviews: true`), ViteHub records a `pageview` event whenever a page opens and whenever `location.pathname` changes:

- In **Nuxt**, ViteHub registers a client-only Nuxt plugin that calls `trackPageviews()`.
- In **Vite apps with `index.html`**, ViteHub injects a `<script type="module">` tag into `<head>` that calls `trackPageviews()`.

Set `pageviews: false` to disable both injections. Calls to `track()` in the browser and `analytics.track()` on the server still work. See [Client](/docs/analytics/client) for frameworks that do not use `index.html`.

## Local development and `remote`

- With `driver: 'database'` or `driver: 'kv'`, `vite dev` writes to your app's local Database or KV store. Your own driver module also runs in `vite dev`.
- With `driver: 'posthog'`, `vite dev` uses the in-memory driver instead, keeping up to 10,000 events in process memory and requiring no provider keys.
- Set `remote: true` to send the events of `vite dev` to PostHog as well. Production builds always use the configured `driver` and ignore `remote`.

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
import type { AnalyticsDriver } from 'vite-hub/analytics'

export default function createMyDriver(env: Readonly<Record<string, unknown>>): AnalyticsDriver {
  const endpoint = String(env.MY_ANALYTICS_URL ?? '')
  const secret = String(env.MY_ANALYTICS_SECRET ?? '')

  return {
    name: 'my-analytics',
    async write(events) {
      const response = await fetch(`${endpoint}/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(events),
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
| `write(events)` | Yes | Persist a batch of `AnalyticsEvent` objects. Throw on failure. |
| `salt(day)` | Yes | Return the hashing secret for a UTC day string (`YYYY-MM-DD`). |
| `query(query)` | No | Run a `ResolvedAnalyticsQuery` and return `AnalyticsRow[]`. ViteHub fills missing zero-count steps when `every` is set. Omit for write-only drivers. |
| `funnel(query)` | No | Return `AnalyticsFunnelStep[]` for `{ since, until, steps }`. |
| `deleteUser(user)` | No | Clear a deleted user ID from stored events when ViteHub Auth deletes that account. |

If a driver omits `query` or `funnel`, calling that method returns [`ANALYTICS_OPERATION_UNSUPPORTED`](/docs/analytics/diagnostics/analytics_operation_unsupported).

## Integration with Auth

When [Auth](/docs/auth) is enabled in the same app:

- The browser collection route reads the session only when the incoming request carries a `Cookie` header, and sets `user` to the signed-in user's ID.
- When Auth deletes a user account, ViteHub calls `driver.deleteUser(userId)` to set `user` to `null` on that user's events while keeping event counts intact (supported by `database`, `kv`, and `memory`; not implemented by `posthog`).
