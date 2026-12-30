import type { ViteHubConsoleAnalyticsSection } from "@vite-hub/internal/console"

/** Console section for Analytics: visitors, page views, and sessions over time, with the pages, sources, and events behind them. */
export const analyticsConsoleSection: ViteHubConsoleAnalyticsSection = {
  description: "See visitors, page views, and events.",
  icon: "i-vitehub-analytics",
  id: "analytics",
  label: "Analytics",
  view: {
    kind: "analytics",
    notice: "Visitors are counted for each day in UTC, without cookies. A person who returns on another day counts again.",
  },
}
