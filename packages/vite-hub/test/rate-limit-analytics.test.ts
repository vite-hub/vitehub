import { createAnalytics, installAnalytics } from "@vite-hub/analytics"
import { installedAnalyticsKey } from "@vite-hub/internal/runtime/primitive-analytics"
import { checkRateLimit } from "@vite-hub/rate-limit"
import { expect, it, vi } from "vitest"

import type { AnalyticsEvent } from "@vite-hub/analytics"

it("records refusals with headers alone and with a Standard Context request", async () => {
  const events: AnalyticsEvent[] = []
  installAnalytics(createAnalytics({
    name: "test",
    salt: async day => day,
    write: async (added) => { events.push(...added) },
  }))
  try {
    const waitUntil = vi.fn()
    const standard = { waitUntil, vendor: "test", req: new Request("https://example.com/search"), res: { headers: new Headers() } }
    const inputs = [
      { headers: new Headers() },
      { headers: new Headers(), "~standard": standard },
      { headers: new Headers(), req: standard.req, "~standard": standard },
    ]
    for (const [index, input] of inputs.entries()) {
      const check = () => checkRateLimit(input, "analytics-context", { key: String(index), limit: 1, window: "1m" })
      await check()
      expect((await check())[0]?.code).toBe("RATE_LIMIT_LIMITED")
    }
    expect(waitUntil).toHaveBeenCalledTimes(2)
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise))
    await vi.waitFor(() => expect(events).toHaveLength(3))
    expect(events.map(event => event.path)).toEqual(expect.arrayContaining([null, "/search", "/search"]))
  } finally {
    Reflect.deleteProperty(globalThis, installedAnalyticsKey)
  }
})
