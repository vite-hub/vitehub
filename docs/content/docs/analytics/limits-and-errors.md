---
title: Analytics limits and errors
description: Hard limits, UTC time boundaries, daily visitor hashing and what is never stored, and every Analytics error code.
navigation.title: Limits and errors
navigation.order: 7
icon: i-lucide-circle-alert
---

## Limits

| Item | Limit | Notes |
| --- | --- | --- |
| Event name | 1 to 100 characters | Must contain at least one non-whitespace character. |
| Properties per event | 30 | Flat key-value map only. |
| Property key | 1 to 64 characters | Letters, digits, `_`, `.`, `$`, or `-` only. |
| Property value | String up to 1,000 characters, finite number, boolean, or `null` | Objects, arrays, `NaN`, `Infinity`, and `undefined` are rejected. |
| `path` | 300 characters | Pathname only; query strings and fragments are removed. |
| `referrer`, `source`, `medium`, `campaign` | 200 characters each | `referrer` keeps only the external hostname without leading `www.`. |
| Browser request body | 16,384 bytes (16 KiB) | Larger bodies return HTTP `413`. |
| Browser rate limit | 120 events per minute per address | Counted in memory per server process. IPv6 addresses are grouped by `/64`. Over-limit requests return HTTP `429`. |
| Query `limit` | 1 to 1,000 (default 10) | Applies to `by` groups. |
| Query time steps (`every`) | 1,000 steps | Longer ranges return `ANALYTICS_QUERY_INVALID`. |
| `funnel()` steps | 2 to 10 distinct event names | Duplicate or fewer than 2 steps return `ANALYTICS_QUERY_INVALID`. |
| Session gap | 30 minutes | Two events from the same visitor 30 minutes or more apart start a new session. |
| `database` retention | `365d` default | Configurable with `analytics.retention`. Reads exclude expired events from the first event of each UTC day. Writes delete them in batches of up to 1,000. |
| `kv` retention and read cap | `90d` default, 2,000 keys per read | Configurable with `analytics.retention`. The cap counts all signed-in batches across the range plus anonymous batches until one hour after their UTC day ends. Cloudflare also limits requests to 1,000 KV operations. [KV read and deletion limits](/docs/analytics/configure#kv). |
| `memory` driver (`vite dev` / tests) | 10,000 events | Keeps only the newest 10,000 events in process memory. |
| `cloudflare` properties | 12,000 bytes per event | All properties of one event together may have at most 12,000 bytes, else `ANALYTICS_EVENT_INVALID`. |
| `cloudflare` retention and reads | 3 months; 50,000 events for `sessions` and `funnel` | Exceeding 50,000 raw events returns `ANALYTICS_RANGE_TOO_LARGE`. New events take up to about 1 minute to appear in reads, and counts are sampled at high traffic. Free plan: 100,000 events a day. |
| Hosted HTTP requests (`cloudflare`, `plausible`, `posthog`, `umami`) | 30-second HTTP timeout | PostHog reads of 50,000 rows or more return `ANALYTICS_RANGE_TOO_LARGE`. |

## UTC time and boundaries

All timestamps are stored in UTC milliseconds since the Unix epoch.

- Time series steps (`hour`, `day`, `week`, `month`) align to UTC boundaries. On `plausible`, set the site time zone in Plausible to UTC so its steps match ViteHub.
- Weeks start on Monday at `00:00:00.000Z`.
- Query ranges are half-open: `time >= since` and `time < until`.
- Daily visitor salts rotate at `00:00:00.000Z`. Because the visitor hash changes at midnight UTC:
  - A visit that crosses midnight UTC splits into two sessions.
  - `metric: 'visitors'` over a multi-day range counts distinct daily visitor hashes (visitor-days), not unique people across multiple days.
  - `analytics.funnel()` counts visitors who completed every step in order on the same UTC day.

## Daily visitor hash and what is not stored

ViteHub Analytics does not set or read cookies of its own. When [Auth](/docs/auth) is enabled in the same app, the browser route asks Auth for the signed-in user only when the incoming request already carries a `Cookie` header.

Each event from a request gets a `visitor` value computed as the first 16 bytes (32 lowercase hex characters) of:

```txt
HMAC-SHA256(dailySalt, host + "\n" + addressKey + "\n" + userAgent)
```

- IPv6 addresses are truncated to their `/64` network prefix before hashing.
- The `database` driver generates a random UUID salt per UTC day in `vitehub_analytics_salts` and deletes older salts on the first event of the next UTC day.
- The `kv` driver stores a random UUID salt per UTC day with a 2-day TTL.
- The `cloudflare` driver derives the daily salt from `CLOUDFLARE_API_TOKEN` and the UTC date (`YYYY-MM-DD`).
- The `plausible` driver derives the daily salt from `PLAUSIBLE_DOMAIN` and the UTC date (`YYYY-MM-DD`).
- The `posthog` driver derives the daily salt from `POSTHOG_API_KEY` and the UTC date (`YYYY-MM-DD`).
- The `umami` driver derives the daily salt from `UMAMI_WEBSITE_ID`, `UMAMI_API_KEY`, and the UTC date (`YYYY-MM-DD`).

ViteHub Analytics does not store:

- Client IP addresses.
- Raw `User-Agent` strings (only parsed `browser`, `os`, and `device`).
- Cookies.
- URL fragments (`#...`) or query parameters other than `utm_source`, `utm_medium`, and `utm_campaign`.

What each hosted or custom driver receives:

- `cloudflare` and `posthog` receive only the daily visitor hash, not the visitor's IP address or raw `User-Agent`.
- `plausible` and `umami` receive the visitor's IP address and `User-Agent` from your server, as they would from their own browser script, because they tell visitors apart themselves.
- A custom driver receives `{ address, userAgent, host }` as the optional second argument `client` of `write(events, client)` when a request caused the events.

When Auth deletes a user account, ViteHub calls `deleteUser()` on the driver to set `user` to `null` on that user's events while keeping event counts unchanged. This runs on `database`, `kv`, and `memory`. `cloudflare`, `plausible`, `posthog`, and `umami` do not implement `deleteUser` (`plausible` and `umami` do not receive the user ID).

On eventually consistent KV stores, deletion can miss recent writes that are not visible yet. Use Database if you need immediate deletion.

## Errors

A wrong option fails when the app starts or builds. `analytics.track()`, `query()`, and `funnel()` never throw for a failure of the event or the store: they return `[error, undefined]`, and `error.code` names what failed. When Plausible or Umami silently drops an event (for example, an unknown site or a bot), the driver returns `ANALYTICS_OPERATION_FAILED`. See [Analytics diagnostics](/docs/analytics/diagnostics) for every code and how to fix it.
