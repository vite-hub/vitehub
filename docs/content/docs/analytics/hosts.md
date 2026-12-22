---
title: Analytics hosts
description: Compare host headers, waitUntil behavior, driver capabilities, recommended drivers per host, and hosted driver setup and limits.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

Analytics runs on every ViteHub host: Cloudflare Workers, Vercel, Netlify, Node, and Deno. The host determines whether `country` is filled automatically, whether `waitUntil` keeps unawaited server writes alive, and which backing store fits best.

## What each host gives

| Host | `country` header | `waitUntil` on `analytics.track(..., { event })` | Fits best |
| --- | --- | --- | --- |
| `cloudflare` | `cf-ipcountry` | Yes, via the Worker execution context. | `database` (D1 or Postgres), `kv` (Workers KV for low traffic), `cloudflare` (Workers Analytics Engine), `plausible`, `posthog`, or `umami`. |
| `vercel` | `x-vercel-ip-country` | When the request event exposes `waitUntil`; otherwise `await analytics.track()`. | `database` (Postgres or libSQL), `kv` (Upstash Redis for low traffic), `plausible`, `posthog`, or `umami`. |
| `netlify` | `x-nf-geo` (base64 JSON `country.code`) | When the request event exposes `waitUntil`; otherwise `await analytics.track()`. | `database` (Postgres or libSQL), `kv`, `plausible`, `posthog`, or `umami`. |
| `node` | None (`null`) | Long-lived process keeps writes alive; `await` when you need `[error]`. | `database` (SQLite/libSQL on one server, Postgres on multiple instances), `kv` (Redis/Postgres), `plausible`, `posthog`, or `umami`. |
| `deno` | None (`null`) | When the request event exposes `waitUntil`; otherwise `await analytics.track()`. | `database` (Postgres or libSQL), `kv` (Deno KV for low traffic), `plausible`, `posthog`, or `umami`. |

### Country detection

ViteHub reads `cf-ipcountry`, then `x-vercel-ip-country`, then `x-nf-geo`. Only two uppercase ASCII letters other than `XX` are accepted; anything else becomes `null`. On Node and Deno, `country` is `null` unless a proxy in front of your server adds one of those headers.

### `waitUntil` and awaiting writes

When you call `analytics.track(name, props, { event })` inside a route handler, ViteHub looks for `waitUntil` on the event or its host runtime context and registers the write promise automatically. On Cloudflare Workers, this lets a fire-and-forget `void analytics.track(...)` finish after the response is sent. If you need the `[error]` result or run on a serverless host without `waitUntil` on the event, `await analytics.track(...)` before returning the response.

The browser route (`POST <base>/_vitehub/analytics`) always awaits the write before answering `204` or `502`.

### Rate limit scope and proxies

The browser route limits each client address to 120 events per minute in memory per server process or isolate. On Node behind a reverse proxy such as Caddy or nginx, set `trustProxy: true` (or `VITEHUB_TRUST_PROXY=1`) so both the visitor hash and the rate limit read the client address from `X-Forwarded-For` and the origin check sees `https:`.

## Compare the drivers

| Capability | `database` | `kv` | `cloudflare` | `plausible` | `posthog` | `umami` | `memory` (`vite dev` / tests) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Hosts | All | All | Cloudflare only | All | All | All | Local dev and tests |
| `write` | Yes | Yes | Yes (`ANALYTICS` binding) | Yes (`/api/event`) | Yes (`/batch/`) | Yes (`/api/send`) | Yes (last 10,000 events) |
| `query` | Yes (SQL) | Yes (in memory, up to 2,000 keys) | Yes (SQL API; `sessions` caps at 50,000 events) | Yes (Stats API, with key; no `users`) | Yes (HogQL, with personal key + project ID) | Partial (with key; no `users`, limits below) | Yes |
| `funnel` | Yes (SQL) | Yes (in memory, up to 2,000 keys) | Yes (up to 50,000 events) | No | Yes (HogQL, with personal key + project ID) | No | Yes |
| `names` | Yes (SQL) | Yes (in memory, up to 2,000 keys) | Yes (exact `lastSeen`) | Yes (with key; hour/day `lastSeen`) | Yes (HogQL, with personal key + project ID) | Yes (with key; hour/day `lastSeen`) | Yes |
| `deleteUser` | Yes (sets `user = null`) | Yes (rewrites matching keys) | No | No (user ID not sent) | No | No (user ID not sent) | Yes |
| `retention` | `365d` default, cleaned daily | `90d` default, key `expiresAt` | 3 months | Managed in Plausible | Managed in PostHog | Managed in Umami | Fixed 10,000-event cap |
| Visitor data sent | Daily hash only | Daily hash only | Daily hash only | Visitor IP address and `User-Agent` | Daily hash only | Visitor IP address and `User-Agent` | Daily hash only |
| Daily salt | Random UUID in `vitehub_analytics_salts`, deleted next UTC day | Random UUID in KV, 2-day TTL | Derived from `CLOUDFLARE_API_TOKEN` and UTC day | Derived from `PLAUSIBLE_DOMAIN` and UTC day | Derived from `POSTHOG_API_KEY` and UTC day | Derived from `UMAMI_WEBSITE_ID`, `UMAMI_API_KEY`, and UTC day | Random UUID per process + UTC day |
| Best for | Most apps (SQLite, D1, libSQL, Postgres) | Small sites without a Database | Cloudflare Workers apps using Analytics Engine | Plausible Cloud or self-hosted sites | Existing PostHog workspaces | Umami Cloud or self-hosted sites | Local dev for hosted drivers and unit tests |

With the `database` driver, make sure the Analytics migration (`vitehub_analytics_events` and `vitehub_analytics_salts`) is applied on your production database before deploying. See [Migrate when you deploy](/docs/database/migrations#migrate-when-you-deploy).

## Cloudflare Analytics Engine

The `cloudflare` driver works only on the Cloudflare host. ViteHub adds the `ANALYTICS` binding to the Worker with dataset `<package.json name>_analytics`. To use another dataset, declare `nitro.cloudflare.wrangler.analytics_engine_datasets: [{ binding: 'ANALYTICS', dataset: '...' }]`.

Set both environment variables in `.env` for local runs with `remote: true`, and on your host in production (keep `CLOUDFLARE_API_TOKEN` secret). The `ANALYTICS` binding and both variables are required:

| Variable or binding | Format / example | Permission | Used for |
| --- | --- | --- | --- |
| `ANALYTICS` (binding) | Workers Analytics Engine binding | Worker binding | Required. Added by ViteHub to write events. |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID string | Account ID | Required. Targets the account's SQL API endpoint. |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token | **Account Analytics: Read** | Required. Authenticates SQL reads and derives the daily visitor salt. |

### Behavior and limits

- Answers `query()`, `funnel()`, and `names()`, with exact `lastSeen` timestamps in `names()`. Does not implement `deleteUser()`.
- Keeps events for 3 months.
- A new event takes up to about 1 minute to appear in reads.
- Samples events at high traffic, so counts become estimates.
- All properties of one event together may have at most 12,000 bytes. Larger events return [`ANALYTICS_EVENT_INVALID`](/docs/analytics/diagnostics/analytics_event_invalid).
- `metric: 'sessions'` and `funnel()` read raw events, at most 50,000 events per read. Larger ranges return [`ANALYTICS_RANGE_TOO_LARGE`](/docs/analytics/diagnostics/analytics_range_too_large).
- Cloudflare's Free plan includes 100,000 events a day.
- Receives only the daily visitor hash, not the visitor's IP address or raw `User-Agent`. SQL API requests time out after 30 seconds.

## Plausible

Set these environment variables in `.env` for local runs with `remote: true`, and on your host in production (keep `PLAUSIBLE_API_KEY` secret):

| Variable | Format / example | Required | Used for |
| --- | --- | --- | --- |
| `PLAUSIBLE_DOMAIN` | Site domain (for example `shop.example`) | Yes | Identifies the site for writes and reads. |
| `PLAUSIBLE_API_KEY` | Plausible Stats API key | For reads | Optional. Enables `query()` and `names()`. Plausible Cloud sells the Stats API with its Business plan; Community Edition includes it. |
| `PLAUSIBLE_HOST` | `https://plausible.io` (default) or own server URL | No | Optional. Base URL of your own Plausible server. |

### Behavior and limits

- Supports `query()` and `names()` when `PLAUSIBLE_API_KEY` is set. Does not support `metric: 'users'`, filtering or grouping by `user`, `funnel()`, or `deleteUser()`. The user ID is not sent.
- Set the time zone of the Plausible site to UTC, because ViteHub time steps are in UTC.
- Events without a request (such as a background job) count as one more visitor when `event` is not set.
- `referrer`, `country`, and UTM values (`source`, `medium`, `campaign`) belong to the visit, so a ranking by any of them counts every page view of that visit.
- `country` comes from the visitor's IP address.
- `lastSeen` in `names()` is the start of the hour, or the start of the day for ranges longer than 31 days.
- `browser` and `os` values use Plausible's own names, such as `Mac`.
- Your server sends the visitor's IP address and `User-Agent` to Plausible, as Plausible's own script would, because Plausible tells visitors apart itself.
- When Plausible silently drops an event (such as for an unknown site or a bot), the driver returns [`ANALYTICS_OPERATION_FAILED`](/docs/analytics/diagnostics/analytics_operation_failed). HTTP requests time out after 30 seconds.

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
- `distinct_id` is set to `user` when present, else the daily `visitor` hash, else `'server'`. PostHog receives only the daily visitor hash, not the visitor's IP address or raw `User-Agent`.
- PostHog can take about 10 minutes to show an event, so `query()`, `funnel()`, and `names()` can miss the newest ones.
- PostHog HTTP requests time out after 30 seconds. HogQL reads without `by` (or with `every`) cap at 50,000 rows per query.

## Umami

Set these environment variables in `.env` for local runs with `remote: true`, and on your host in production (keep `UMAMI_API_KEY` secret):

| Variable | Format / example | Required | Used for |
| --- | --- | --- | --- |
| `UMAMI_WEBSITE_ID` | Website ID from Umami | Yes | Identifies the website for writes and reads. |
| `UMAMI_API_KEY` | Umami API key | For reads | Optional. Enables `query()` and `names()`. |
| `UMAMI_HOST` | Own server URL (for example `https://umami.example.com`) | No | Optional. Without it, ViteHub uses Umami Cloud. |

### Behavior and limits

- Supports `query()` and `names()` when `UMAMI_API_KEY` is set. Does not support `metric: 'users'`, `funnel()`, or `deleteUser()`. The user ID is not sent.
- These queries return [`ANALYTICS_OPERATION_UNSUPPORTED`](/docs/analytics/diagnostics/analytics_operation_unsupported):
  - `by` together with `every`
  - `metric: 'sessions'` with `every`
  - `metric: 'visitors'` with `every` for an event other than `pageview`
  - Ranking a custom event by a built-in column
  - Ranking by a property (`props.<key>`) with a metric other than `events`, without a custom `event` name, or with `where` filters
  - `where` filters on `name`, `user`, properties (`props.<key>`), `null`, or values that contain a comma
- Rankings leave out events without a value for the grouped field, so there is no `null` row.
- `visitors` and `sessions` without `event` count page views only.
- `lastSeen` in `names()` is the start of the hour, or the start of the day for ranges longer than 31 days.
- `browser` and `os` values use Umami's own names, such as `chrome`.
- Your server sends the visitor's IP address and `User-Agent` to Umami, as Umami's own script would, because Umami tells visitors apart itself.
- When Umami silently drops an event (such as when Umami treats the browser as a bot), the driver returns [`ANALYTICS_OPERATION_FAILED`](/docs/analytics/diagnostics/analytics_operation_failed). HTTP requests time out after 30 seconds.
