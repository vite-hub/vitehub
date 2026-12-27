# @vite-hub/analytics

`@vite-hub/analytics` records events from the server and the browser and queries them back. Events live in the app's own Database or KV, or go to Cloudflare, Plausible, PostHog, or Umami. An app that uses `vite-hub` turns it on with `vitehub({ analytics: true })` and imports from `vite-hub/analytics`. See the [Analytics docs](https://vitehub.dev/docs/analytics).

## Exports

| Entry | Purpose |
| --- | --- |
| `@vite-hub/analytics` | `analytics` with `track()`, `query()`, and `funnel()`, and `createAnalytics(driver)` for a script or a test |
| `@vite-hub/analytics/client` | `track()` and `trackPageviews()` for the browser |
| `@vite-hub/analytics/database` | `analyticsTables` and `analyticsPostgresTables`, the Drizzle table of the `database` driver |
| `@vite-hub/analytics/drivers/cloudflare` | `createCloudflareAnalyticsDriver()` for Workers Analytics Engine |
| `@vite-hub/analytics/drivers/database` | `createDatabaseAnalyticsDriver()` for SQLite, D1, libSQL, and Postgres |
| `@vite-hub/analytics/drivers/kv` | `createKVAnalyticsDriver()` |
| `@vite-hub/analytics/drivers/memory` | `createMemoryAnalyticsDriver()` for tests |
| `@vite-hub/analytics/drivers/plausible` | `createPlausibleAnalyticsDriver()` |
| `@vite-hub/analytics/drivers/posthog` | `createPostHogAnalyticsDriver()` |
| `@vite-hub/analytics/drivers/umami` | `createUmamiAnalyticsDriver()` |
| `@vite-hub/analytics/operations` | `analyticsOperations` for `analytics.query` and `analytics.funnel` |
| `@vite-hub/analytics/runtime` | `createAnalyticsHandler()`, the route of the browser events |
| `@vite-hub/analytics/vite` | `hubAnalytics()`, which `vitehub()` adds for you |

## Use it without an app

```ts
import { createAnalytics } from "@vite-hub/analytics"
import { createMemoryAnalyticsDriver } from "@vite-hub/analytics/drivers/memory"

const analytics = createAnalytics(createMemoryAnalyticsDriver())

await analytics.track("order_paid", { plan: "pro", total: 42 })

const [error, rows] = await analytics.query({ event: "order_paid", by: "props.plan" })
if (error) throw error
console.log(rows) // [{ group: "pro", value: 1 }]
```

`query()` returns one number, a time series with `every`, a ranking with `by`, or a time series for each value with both.

## Upgrade the user index

If you use `analyticsTables` or `analyticsPostgresTables` and already have the full user index, run this migration once on SQLite or Postgres. Startup keeps an existing index with the same name. The partial index skips anonymous events.

```sql
BEGIN;
DROP INDEX IF EXISTS "vitehub_analytics_events_user";
CREATE INDEX "vitehub_analytics_events_user" ON "vitehub_analytics_events" ("user") WHERE "user" IS NOT NULL;
COMMIT;
```
