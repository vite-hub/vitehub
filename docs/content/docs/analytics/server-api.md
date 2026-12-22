---
title: Analytics server API
description: Record events with analytics.track(), query numbers, time series, rankings, grouped series, funnels, and event names, and inspect via CLI or MCP.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

Import `analytics` from `vite-hub/analytics` in server routes, Nitro plugins, queues, or schedules. In Nuxt server files, `analytics` is also auto-imported.

Every method on `analytics` returns a `[error, data]` tuple (`Result<T, AnalyticsErrorCode>`):

```ts [server/api/stats.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, rows] = await analytics.query({ metric: 'visitors', since: '7d' })
  if (error) return { ok: false, code: error.code, why: error.why }
  return { ok: true, visitors: rows[0]?.value ?? 0 }
})
```

- On success, `error` is `undefined` and `data` holds the result.
- On failure, `error` has `code`, `why`, `fix`, `status`, and `cause` (when a driver threw), and `data` is `undefined`.

## `analytics.track()`

Records a single event:

```ts [server/api/checkout.post.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const [error] = await analytics.track(
    'order_paid',
    { plan: 'pro', total: 42, annual: true },
    { event, user: 'user_123' },
  )
  if (error) console.error(error.code, error.why)
  return { paid: true }
})
```

`analytics.track(name, props?, options?)` returns `Promise<Result<void, AnalyticsErrorCode>>`.

| Argument | Type | Description |
| --- | --- | --- |
| `name` | `string` | Event name, 1 to 100 non-blank characters. Page views use `'pageview'`. |
| `props` | `AnalyticsProperties` | Optional object of up to 30 flat properties. Keys: 1 to 64 characters matching `A-Z`, `a-z`, `0-9`, `_`, `.`, `$`, `-`. Values: string (at most 1,000 characters), finite number, boolean, or `null`. |
| `options.event` | `unknown` | Optional H3 event or Web `Request`. Fills request fields and passes the write promise to `waitUntil` when the host provides it. |
| `options.user` | `string` | Optional signed-in user ID to attach to the event. |

When you pass `options.event`, ViteHub extracts:

- `path`: pathname without query string (up to 300 characters). Taken from the same-origin `Referer` header when present, or from `request.url` for `GET` requests. For a `POST` request without a same-origin `Referer`, `path` is `null`.
- `referrer`: hostname of an external `Referer` with leading `www.` removed (up to 200 characters), or `null` for same-origin or missing referrers.
- `country`: two-letter ISO 3166-1 alpha-2 code from host headers when available, else `null`.
- `device`, `browser`, `os`: parsed from `User-Agent`. `device` is `'desktop'`, `'mobile'`, `'tablet'`, or `null` when neither browser nor OS is recognized.
- `source`, `medium`, `campaign`: `utm_source`, `utm_medium`, and `utm_campaign` from the page URL (up to 200 characters each).
- `visitor`: daily HMAC-SHA256 hash of host, client address, and `User-Agent`.

When you omit `options.event`, such as in a background job or schedule, all request fields and `visitor` are `null`:

```ts [server/jobs/report.ts]
import { analytics } from 'vite-hub/analytics'

export async function recordReportSent(userId: string) {
  return await analytics.track('report_sent', { format: 'csv' }, { user: userId })
}
```

## `analytics.query()`

Counts events, daily visitors, sessions, or signed-in users across a time range. Returns `Promise<Result<AnalyticsRow[], AnalyticsErrorCode>>`, where each row has `{ time?: string, group?: string | null, value: number }`.

### Query options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `metric` | `'events' \| 'visitors' \| 'sessions' \| 'users'` | `'events'` | What to count: total events, distinct daily visitor hashes, visits separated by 30 minutes of inactivity, or distinct non-null `user` IDs. |
| `event` | `string` | All events | Count only events with this exact name, such as `'pageview'` or `'order_paid'`. |
| `since` | `Duration \| Date` | `'30d'` | Start of the range (inclusive): a duration before now, such as `'24h'` or `'7d'`, or a `Date`. |
| `until` | `Date` | Now | End of the range (exclusive). Must be after `since`. |
| `every` | `'hour' \| 'day' \| 'week' \| 'month'` | None | Split the result into UTC time steps. Missing steps are filled with `0`. Weeks start on Monday. Maximum 1,000 steps. |
| `by` | `AnalyticsField` | None | Group counts by one field, ordered by `value` descending, then group name ascending with `null` last. Groups with `value === 0` are omitted. |
| `where` | `Partial<Record<AnalyticsField, AnalyticsProperty>>` | `{}` | Filter to events whose fields match every given value. Pass `null` to match missing values. |
| `limit` | `number` | `10` | Maximum number of `by` groups to return, from `1` to `1000`. |

### Fields for `by` and `where`

`AnalyticsField` accepts any built-in column or any custom property as `props.<key>`:

- Built-in columns: `'name'`, `'path'`, `'referrer'`, `'country'`, `'device'`, `'browser'`, `'os'`, `'source'`, `'medium'`, `'campaign'`, `'user'`.
- Custom properties: `'props.<key>'`, such as `'props.plan'` or `'props.total'`. Values in `group` are strings or `null`.

On `plausible` and `umami`, `browser` and `os` use the platform's own names (such as `Mac` in Plausible or `chrome` in Umami), and some query shapes are unsupported. See [Analytics hosts](/docs/analytics/hosts) for each driver's query limits.

### Query shapes

`every` and `by` control the shape of `AnalyticsRow[]`:

#### One number

Omit both `every` and `by` to get a single-element array `[{ value }]`:

```ts [server/api/analytics/total.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, rows] = await analytics.query({
    event: 'order_paid',
    since: '7d',
  })
  if (error) return { error: error.code }
  // rows: [{ value: 18 }]
  return { paidOrders: rows[0]?.value ?? 0 }
})
```

#### Time series

Pass `every` without `by` to get one row per UTC step (`{ time, value }`), including `0` for steps with no events:

```ts [server/api/analytics/daily-visitors.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, rows] = await analytics.query({
    metric: 'visitors',
    event: 'pageview',
    every: 'day',
    since: '7d',
  })
  if (error) return { error: error.code }
  // rows: [{ time: '2026-12-16T00:00:00.000Z', value: 42 }, ...]
  return { days: rows }
})
```

#### Ranking

Pass `by` without `every` to get up to `limit` rows (`{ group, value }`), highest first:

```ts [server/api/analytics/top-pages.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, rows] = await analytics.query({
    event: 'pageview',
    metric: 'visitors',
    by: 'path',
    where: { country: 'ES' },
    since: '30d',
    limit: 20,
  })
  if (error) return { error: error.code }
  // rows: [{ group: '/pricing', value: 120 }, { group: '/', value: 95 }]
  return { pages: rows }
})
```

#### Series per value

Pass both `by` and `every` to find the top `limit` groups across the range and return a full zero-filled time series (`{ time, group, value }`) for each group:

```ts [server/api/analytics/plans-by-day.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, rows] = await analytics.query({
    event: 'order_paid',
    by: 'props.plan',
    every: 'day',
    since: '7d',
    limit: 5,
  })
  if (error) return { error: error.code }
  // rows: [{ time: '2026-12-16T00:00:00.000Z', group: 'pro', value: 4 }, ...]
  return { series: rows }
})
```

## `analytics.funnel()`

Counts how many daily visitors completed an ordered sequence of events. Each step only counts visitors who reached every earlier step at an earlier or equal timestamp on the same UTC day (because the visitor hash changes daily).

```ts [server/api/analytics/funnel.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, steps] = await analytics.funnel({
    steps: ['pageview', 'signup', 'order_paid'],
    since: '30d',
  })
  if (error) return { error: error.code }
  // steps: [{ event: 'pageview', visitors: 400 }, { event: 'signup', visitors: 38 }, { event: 'order_paid', visitors: 12 }]
  return { steps }
})
```

- `steps` must contain 2 to 10 distinct event names, or `funnel()` returns [`ANALYTICS_QUERY_INVALID`](/docs/analytics/diagnostics/analytics_query_invalid).
- Events with `visitor: null` (server events tracked without `{ event }`) are not counted in funnels.
- `since` defaults to `'30d'` and `until` defaults to now.
- Supported by `database`, `kv`, `cloudflare` (up to 50,000 events), `posthog`, and `memory`. Returns `ANALYTICS_OPERATION_UNSUPPORTED` on `plausible` and `umami`.

## `analytics.names()`

Lists the event names recorded in a time range, ordered by count descending then name ascending (up to 1,000 names). Each entry is `{ name: string, count: number, lastSeen: number }`, where `lastSeen` is milliseconds since the Unix epoch. `lastSeen` is exact on `database`, `kv`, `cloudflare`, `posthog`, and `memory`, and is the start of the hour (or the start of the day for ranges over 31 days) on `plausible` and `umami`.

```ts [server/api/analytics/names.get.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async () => {
  const [error, events] = await analytics.names({ since: '7d' })
  if (error) return { error: error.code }
  return { events }
})
```

## `createAnalytics()`

In scripts or unit tests outside a running ViteHub server, create a standalone instance over any `AnalyticsDriver`:

```ts [server/scripts/test-analytics.ts]
import { createAnalytics } from 'vite-hub/analytics'
import type { AnalyticsDriver, AnalyticsEvent } from 'vite-hub/analytics'

const recorded: AnalyticsEvent[] = []
const driver: AnalyticsDriver = {
  name: 'test',
  async write(events) { recorded.push(...events) },
  async salt(day) { return `test:${day}` },
}

const instance = createAnalytics(driver)
await instance.track('order_paid', { total: 42 })
```

## CLI and MCP operations

Analytics registers three read operations (`analytics.query`, `analytics.names`, and `analytics.funnel`) for the CLI, the [Console](/docs/console), and MCP. `analytics.query` is the default CLI command under `vitehub analytics`:

```bash [commands/cli]
pnpm vitehub analytics --metric visitors --every day --since 7d
pnpm vitehub analytics --event pageview --by path --limit 10
pnpm vitehub analytics names --since 30d
pnpm vitehub analytics funnel pageview signup order_paid --since 30d
```

`--since` takes a duration, such as `24h` or `7d`, or an ISO timestamp, such as `2026-12-01T00:00:00Z`. `--until` takes an ISO timestamp and defaults to now. Add `--json` to any command for JSON output.
