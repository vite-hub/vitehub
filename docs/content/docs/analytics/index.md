---
title: Analytics
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Record page views and custom events from the browser and server, and query counts, time series, rankings, and funnels back.
navigation.order: 1
icon: i-vitehub-analytics
---

::product-hero{install="vitehub add analytics" headline="Record page views and events in your app." tagline="Turn on `analytics: true`. Keep events in Database, KV, or a hosted platform, and query them back."}
  :landing-demo{name="analytics"}
::

## How it works

::how-it-works
### [Turn on page views](/docs/analytics/client#automatic-page-views)

The browser gets no cookie and no provider key.

```ts [nuxt.config.ts] {3} fragment
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { analytics: true },
})
```

| Visitor opens | Event | Path |
| --- | --- | --- |
| `/pricing` | `pageview` | `/pricing` |
| `/pricing?plan=pro` from there | none | |
| `/docs` | `pageview` | `/docs` |

### [Record a server event](/docs/analytics/get-started#record-a-server-event)

`{ event }` adds the page, the device, and a daily visitor hash.

```ts [server/api/orders.post.ts] {2} fragment
export default defineEventHandler(async (event) => {
  await analytics.track('order_paid', { plan: 'pro' }, { event })
  return { ok: true }
})
```

| Column | Stored value |
| --- | --- |
| `name` | `order_paid` |
| `path` | `/pricing` |
| `device` | `desktop` |
| `props` | `{ "plan": "pro" }` |

### [Count who finished](/docs/analytics/server-api#analyticsfunnel)

A visitor counts after all steps, in order, on one UTC day.

```ts [server/api/analytics/funnel.get.ts] {2} fragment
const [error, steps] = await analytics.funnel({
  steps: ['pageview', 'signup', 'order_paid'],
  since: '30d',
})
```

| Event | Visitors |
| --- | --- |
| `pageview` | 400 |
| `signup` | 38 |
| `order_paid` | 12 |
::

## Use it when

| You need | Use |
| --- | --- |
| Page views, custom events, rankings, and funnels | Analytics |
| Request logs and server error diagnostics | [Logs](/docs/logs) |
| Application tables with your own schema | [Database](/docs/database) |
| Key-value reads and writes | [KV](/docs/kv) |

## Hosts

::support-matrix{rows="analytics"}
::

Events live in your app's [Database](/docs/database) or [KV](/docs/kv), or go to Cloudflare, Plausible, PostHog, or Umami. Read [Analytics hosts](/docs/analytics/hosts) to compare drivers and host headers.

## Limits

- Event names allow 1 to 100 characters, with up to 30 flat properties of at most 1,000 characters each.
- The browser route accepts bodies up to 16 KiB and 120 events per minute per address.
- Queries return up to 1,000 groups or time steps. KV also has [read limits](/docs/analytics/configure#kv).

See [Limits and errors](/docs/analytics/limits-and-errors).

## Next

- [Record your first event](/docs/analytics/get-started)
- [Configure drivers and retention](/docs/analytics/configure)
- [Read the server API](/docs/analytics/server-api)
- [Inspect reports in the Console, Agents, and dashboards](/docs/analytics/console)

::agent-only
Enable Analytics with `analytics: true` in `vitehub()` or `vitehub: { analytics: true }` in `nuxt.config.ts`, after installing `@vite-hub/analytics`. The default `database` driver adds `vitehub_analytics_events` and `vitehub_analytics_salts` to the default Database and enables `database` when unset. Run `vitehub database generate` and `vitehub database migrate` before starting or deploying. Setting `database: false` with the `database` driver (or `kv: false` with `driver: "kv"`) fails with `VITE_HUB_ANALYTICS_STORE_OFF`.

Import server APIs from `vite-hub/analytics` (`analytics`, `createAnalytics`) and browser APIs from `vite-hub/analytics/client` (`track`, `trackPageviews`). Never import from `@vite-hub/analytics`. Every `analytics.*` method returns `[error, data]` (`Result<T, AnalyticsErrorCode>`). Pass `{ event }` to `analytics.track()` inside a server route so ViteHub extracts path, referrer, country, device, UTM fields, and the daily visitor hash, and passes the write to `waitUntil` when the host provides it.

Page views are automatic in Nuxt and in Vite apps with `index.html` unless `pageviews: false`. Other frameworks call `trackPageviews()` once in the client entry. With a hosted driver (`cloudflare`, `plausible`, `posthog`, or `umami`), `vite dev` keeps up to 10,000 events in memory unless `remote: true`.

Inspect events from the CLI with `vitehub analytics`, `vitehub analytics --by name`, and `vitehub analytics funnel --steps pageview --steps signup`.
::
