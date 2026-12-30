import type { ConsoleRpcResult } from "../../packages/vite-hub/src/console/runtime/rpc.ts"
import type { AnalyticsEvent } from "../../packages/analytics/src/types.ts"
import { createMemoryAnalyticsDriver } from "../../packages/analytics/src/drivers/memory.ts"
import { createAnalytics, installAnalytics } from "../../packages/analytics/src/index.ts"
import { analyticsOperations } from "../../packages/analytics/src/operations.ts"
import { createOperationRegistry } from "../../packages/internal/src/operations.ts"

const hour = 3_600_000
const day = 24 * hour

let state = 20_261_222
function random(): number {
  state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
  return state / 2_147_483_648
}

function choose<T>(weights: ReadonlyArray<readonly [T, number]>): T {
  let left = random() * weights.reduce((sum, [, weight]) => sum + weight, 0)
  return (weights.find(([, weight]) => (left -= weight) <= 0) ?? weights[0]!)[0]
}

const pages = [["/", 34], ["/pricing", 18], ["/docs/get-started", 14], ["/blog/ferry-schedule", 11], ["/docs/queue", 7], ["/docs/database", 6], ["/changelog", 5], ["/about", 3], ["/contact", 2]] as const
const referrers = [[null, 46], ["google.com", 24], ["github.com", 13], ["news.ycombinator.com", 9], ["duckduckgo.com", 5], ["bsky.app", 3]] as const
const countries = [["ES", 28], ["US", 24], ["DE", 13], ["FR", 10], ["GB", 9], ["IN", 7], ["BR", 5], [null, 4]] as const
const systems = [["desktop", "Chrome", "macOS", 30], ["desktop", "Firefox", "Linux", 11], ["desktop", "Edge", "Windows", 14], ["mobile", "Safari", "iOS", 26], ["mobile", "Chrome", "Android", 17], ["tablet", "Safari", "iPadOS", 2]] as const

function sampleEvents(now: number): AnalyticsEvent[] {
  const events: AnalyticsEvent[] = []
  for (let ago = 60; ago >= 0; ago--) {
    const start = Math.floor(now / day) * day - ago * day
    const weekend = [0, 6].includes(new Date(start).getUTCDay())
    const visits = Math.round((34 + (60 - ago) * 0.5) * (weekend ? 0.55 : 1) * (ago === 9 ? 2.4 : 1) * (0.85 + random() * 0.3))
    for (let visit = 0; visit < visits; visit++) {
      const [device, browser, os] = choose(systems.map(([name, app, system, weight]) => [[name, app, system] as const, weight] as const))
      const campaign = random() < 0.08 ? "winter-launch" : null
      const base = { visitor: `visitor-${ago}-${visit}`, user: null, country: choose(countries), device, browser, os, source: campaign && "newsletter", medium: campaign && "email", campaign }
      let time = start + Math.min(23.5, 7 + random() * 9 + random() * 7) * hour
      const add = (name: string, path: string, referrer: string | null = null, props: AnalyticsEvent["props"] = {}) => {
        if (time < now) events.push({ ...base, id: `event-${events.length}`, name, path, props, referrer, time })
        time += (20 + random() * 100) * 1_000
      }
      add("pageview", choose(pages), ago === 9 ? "news.ycombinator.com" : choose(referrers))
      while (random() < 0.55) add("pageview", choose(pages))
      if (random() < 0.14) add("signup", "/signup", null, { plan: random() < 0.3 ? "team" : "free" })
      if (random() < 0.04) add("order_paid", "/checkout", null, { plan: "pro", total: 42 })
    }
    for (const [name, most] of [["api-search", ago === 9 ? 24 : 5], ["invite", 0]] as const) {
      for (let left = Math.floor(random() * (most + 1)); left > 0; left--) {
        const time = start + random() * day
        if (time < now) events.push({ id: `event-${events.length}`, name: "vitehub.rate_limited", path: null, props: { name }, visitor: `limited-${events.length}`, user: null, country: null, device: null, browser: null, os: null, source: null, medium: null, campaign: null, referrer: null, time })
      }
    }
  }
  return events
}

const driver = createMemoryAnalyticsDriver()
if (process.env.VITEHUB_PLAYGROUND_ANALYTICS !== "off") await driver.write(sampleEvents(Date.now()))
installAnalytics(createAnalytics(driver))
const registry = createOperationRegistry([{ operations: analyticsOperations }])

export async function analyticsFixture(operation: string, input: Record<string, unknown>): Promise<ConsoleRpcResult | undefined> {
  if (!operation.startsWith("analytics.")) return undefined
  const result = await registry.call(operation, input, { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "console" })
  return result.ok
    ? { ok: true, value: result.output }
    : { code: "CONSOLE_REQUEST_INVALID", message: result.failure.message, ok: false, status: 400 }
}
