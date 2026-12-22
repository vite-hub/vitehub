---
title: Analytics hosts
description: Compare host headers, waitUntil behavior, driver capabilities, recommended drivers per host, and PostHog keys and scopes.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

Analytics runs on every ViteHub host: Cloudflare Workers, Vercel, Netlify, Node, and Deno. The host determines whether `country` is filled automatically, whether `waitUntil` keeps unawaited server writes alive, and which backing store fits best.

## What each host gives

| Host | `country` header | `waitUntil` on `analytics.track(..., { event })` | Fits best |
| --- | --- | --- | --- |
| `cloudflare` | `cf-ipcountry` | Yes, via the Worker execution context. | `database` (D1 or Postgres), `kv` (Workers KV for low traffic), or `posthog`. |
| `vercel` | `x-vercel-ip-country` | When the request event exposes `waitUntil`; otherwise `await analytics.track()`. | `database` (Postgres or libSQL), `kv` (Upstash Redis for low traffic), or `posthog`. |
| `netlify` | `x-nf-geo` (base64 JSON `country.code`) | When the request event exposes `waitUntil`; otherwise `await analytics.track()`. | `database` (Postgres or libSQL), `kv`, or `posthog`. |
| `node` | None (`null`) | Long-lived process keeps writes alive; `await` when you need `[error]`. | `database` (SQLite/libSQL on one server, Postgres on multiple instances), `kv` (Redis/Postgres), or `posthog`. |
| `deno` | None (`null`) | When the request event exposes `waitUntil`; otherwise `await analytics.track()`. | `database` (Postgres or libSQL), `kv` (Deno KV for low traffic), or `posthog`. |

### Country detection

ViteHub reads `cf-ipcountry`, then `x-vercel-ip-country`, then `x-nf-geo`. Only two uppercase ASCII letters other than `XX` are accepted; anything else becomes `null`. On Node and Deno, `country` is `null` unless a proxy in front of your server adds one of those headers.

### `waitUntil` and awaiting writes

When you call `analytics.track(name, props, { event })` inside a route handler, ViteHub looks for `waitUntil` on the event or its host runtime context and registers the write promise automatically. On Cloudflare Workers, this lets a fire-and-forget `void analytics.track(...)` finish after the response is sent. If you need the `[error]` result or run on a serverless host without `waitUntil` on the event, `await analytics.track(...)` before returning the response.

The browser route (`POST <base>/_vitehub/analytics`) always awaits the write before answering `204` or `502`.

### Rate limit scope and proxies

The browser route limits each client address to 120 events per minute in memory per server process or isolate. On Node behind a reverse proxy such as Caddy or nginx, set `trustProxy: true` (or `VITEHUB_TRUST_PROXY=1`) so both the visitor hash and the rate limit read the client address from `X-Forwarded-For` and the origin check sees `https:`.

## Compare the drivers

| Capability | `database` | `kv` | `posthog` | `memory` (`vite dev` / tests) |
| --- | --- | --- | --- | --- |
| `write` | Yes | Yes | Yes (`/batch/`) | Yes (last 10,000 events) |
| `query` | Yes (SQL) | Yes (in memory, up to 2,000 keys) | Yes (HogQL), with personal key + project ID | Yes |
| `funnel` | Yes (SQL) | Yes (in memory, up to 2,000 keys) | Yes (HogQL), with personal key + project ID | Yes |
| `names` | Yes (SQL) | Yes (in memory, up to 2,000 keys) | Yes (HogQL), with personal key + project ID | Yes |
| `deleteUser` | Yes (sets `user = null`) | Yes (rewrites matching keys) | No | Yes |
| `retention` | `365d` default, cleaned daily | `90d` default, key `expiresAt` | Managed in PostHog | Fixed 10,000-event cap |
| Daily salt | Random UUID in `vitehub_analytics_salts`, deleted next UTC day | Random UUID in KV, 2-day TTL | Derived from `POSTHOG_API_KEY` and UTC day | Random UUID per process + UTC day |
| Best for | Most apps (SQLite, D1, libSQL, Postgres) | Small sites without a Database | Existing PostHog workspaces | Local dev for remote drivers and unit tests |

With the `database` driver, make sure the Analytics migration (`vitehub_analytics_events` and `vitehub_analytics_salts`) is applied on your production database before deploying. See [Migrate when you deploy](/docs/database/migrations#migrate-when-you-deploy).

## PostHog keys and scopes

Set these environment variables in `.env` for local runs with `remote: true`, and as host secrets in production:

| Variable | Format / example | Scope | Used for |
| --- | --- | --- | --- |
| `POSTHOG_API_KEY` | Project API key (`phc_...`) | Project write key | Required. Sends events to `<ingest>/batch/`. |
| `POSTHOG_PERSONAL_API_KEY` | Personal API key (`phx_...`) | **Query Read** | Optional. Required with `POSTHOG_PROJECT_ID` to run `query()`, `funnel()`, and `names()`. |
| `POSTHOG_PROJECT_ID` | Numeric project ID (for example `12345`) | Project settings | Optional. Required with `POSTHOG_PERSONAL_API_KEY` for reads. |
| `POSTHOG_HOST` | `https://us.posthog.com` (default), `https://eu.posthog.com`, or self-hosted URL | Login host | Optional. ViteHub routes writes to `us.i.posthog.com` or `eu.i.posthog.com` automatically and keeps the login host for HogQL queries. |

### How events map to PostHog

- `pageview` is sent as `$pageview` so PostHog's built-in dashboards recognize it, and translated back to `pageview` in ViteHub query results.
- Built-in fields map to PostHog properties: `$pathname`, `$current_url`, `$referring_domain`, `$geoip_country_code`, `$device_type` (`Desktop`, `Mobile`, `Tablet`), `$browser`, `$os`, `utm_source`, `utm_medium`, `utm_campaign`, `$vitehub_user`, and `$vitehub_visitor`.
- A custom property whose name starts with `$` or `utm_` is stored in PostHog as `props.<key>`, so it never replaces a built-in field. Queries still name it `props.<key>`.
- Every event includes `$lib: 'vitehub'`, `$geoip_disable: true`, and `$process_person_profile: user !== null`.
- `distinct_id` is set to `user` when present, else the daily `visitor` hash, else `'server'`.
- PostHog HTTP requests time out after 30 seconds. HogQL reads without `by` (or with `every`) cap at 50,000 rows per query.
