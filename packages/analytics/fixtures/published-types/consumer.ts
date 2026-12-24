import { analytics, createAnalytics } from "@vite-hub/analytics"
import { track, trackPageviews } from "@vite-hub/analytics/client"
import { createKVAnalyticsDriver } from "@vite-hub/analytics/drivers/kv"
import { createMemoryAnalyticsDriver } from "@vite-hub/analytics/drivers/memory"
import { createPostHogAnalyticsDriver } from "@vite-hub/analytics/drivers/posthog"
import { hubAnalytics } from "@vite-hub/analytics/vite"

import type { Analytics, AnalyticsDriver, AnalyticsQuery, AnalyticsRow } from "@vite-hub/analytics"

const driver: AnalyticsDriver = createMemoryAnalyticsDriver()
export const local: Analytics = createAnalytics(driver)
export const hosted: AnalyticsDriver = createPostHogAnalyticsDriver({ apiKey: "phc_example" })
export const kv: typeof createKVAnalyticsDriver = createKVAnalyticsDriver
export const plugins = hubAnalytics({ driver: "kv", retention: "30d" })

const daily: AnalyticsQuery = { every: "day", metric: "visitors", since: "7d" }
export async function visitors(): Promise<AnalyticsRow[]> {
  const [error, rows] = await analytics.query(daily)
  if (error) throw error
  return rows
}

trackPageviews()
track("signup", { plan: "pro" })
await analytics.track("order_paid", { total: 42 }, { user: "user_1" })

// @ts-expect-error a property holds one flat value.
track("signup", { plan: { name: "pro" } })
// @ts-expect-error metrics are a closed list.
export const badMetric: AnalyticsQuery = { metric: "clicks" }
