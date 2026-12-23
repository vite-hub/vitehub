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
| `database` retention | `365d` default | Configurable with `analytics.retention`. Cleaned on the first event of each UTC day. |
| `kv` retention and read cap | `90d` default, 2,000 keys per read | Configurable with `analytics.retention`. The cap counts all signed-in batches across the range plus anonymous batches until one hour after their UTC day ends. Cloudflare also limits requests to 1,000 KV operations. [KV read and deletion limits](/docs/analytics/configure#kv). |
| `memory` driver (`vite dev` / tests) | 10,000 events | Keeps only the newest 10,000 events in process memory. |
| `posthog` requests | 30-second HTTP timeout | Unbounded HogQL queries cap at 50,000 rows. |

## UTC time and boundaries

All timestamps are stored in UTC milliseconds since the Unix epoch.

- Time series steps (`hour`, `day`, `week`, `month`) align to UTC boundaries.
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
- The `posthog` driver derives the daily salt from `POSTHOG_API_KEY` and the UTC date (`YYYY-MM-DD`).

Analytics does not store:

- Client IP addresses.
- Raw `User-Agent` strings (only parsed `browser`, `os`, and `device`).
- Cookies.
- URL fragments (`#...`) or query parameters other than `utm_source`, `utm_medium`, and `utm_campaign`.

When Auth deletes a user account, ViteHub calls `deleteUser()` on the driver to set `user` to `null` on that user's events while keeping event counts unchanged. This runs on `database`, `kv`, and `memory`; the `posthog` driver does not implement `deleteUser`.

On eventually consistent KV stores, deletion can miss recent writes that are not visible yet. Use Database if you need immediate deletion.

## Errors

A wrong option fails when the app starts or builds. `analytics.track()`, `query()`, and `funnel()` never throw for a failure of the event or the store: they return `[error, undefined]`, and `error.code` names what failed. See [Analytics diagnostics](/docs/analytics/diagnostics) for every code and how to fix it.
