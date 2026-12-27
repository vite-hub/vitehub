import { latestBuild } from "./report-core.ts"
import { explainRoute } from "./routes.ts"

import type { BundleEnvironmentReport, BundleRouteExplanation } from "./types.ts"

/**
 * Says what the browser loads on a first visit to a page route, such as `/docs/kv`: the startup files, the files of the
 * route's layout and pages, and the modules that the route adds. `undefined` when no route of the last build matches.
 */
export function explainBundleRoute(reports: readonly BundleEnvironmentReport[], target: string): BundleRouteExplanation | undefined {
  for (const report of latestBuild(reports)) {
    if (report.side !== "client") continue
    const explanation = explainRoute(report, target)
    if (explanation) return explanation
  }
  return undefined
}
