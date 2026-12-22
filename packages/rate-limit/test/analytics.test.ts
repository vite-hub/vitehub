import { installedAnalyticsKey } from "@vite-hub/internal/runtime/primitive-analytics"
import { mockEvent } from "h3"
import { afterEach, expect, it, vi } from "vitest"

import { checkRateLimit } from "../src/index.ts"

afterEach(() => {
  Reflect.deleteProperty(globalThis, installedAnalyticsKey)
})

it("records one event in Analytics for a client that reached a limit in a window", async () => {
  const track = vi.fn()
  Reflect.set(globalThis, installedAnalyticsKey, { track })
  const event = mockEvent("https://example.com/search")
  const check = (key: string) => checkRateLimit(event, "analytics-search", { key, limit: 1, window: "1m" })

  await check("user-1")
  expect(track).not.toHaveBeenCalled()
  await check("user-1")
  await check("user-1")
  expect(track.mock.calls).toEqual([["rate_limited", { name: "analytics-search" }, { event }]])
  await check("user-2")
  await check("user-2")
  expect(track).toHaveBeenCalledTimes(2)
})

it("stops recording at 120 events in a minute", async () => {
  const track = vi.fn()
  Reflect.set(globalThis, installedAnalyticsKey, { track })
  const event = mockEvent("https://example.com/search")
  for (let client = 0; client < 130; client++) {
    for (let call = 0; call < 2; call++) await checkRateLimit(event, "analytics-flood", { key: `user-${client}`, limit: 1, window: "1m" })
  }
  expect(track.mock.calls.length).toBeLessThanOrEqual(120)
  expect(track.mock.calls.length).toBeGreaterThan(100)
})
