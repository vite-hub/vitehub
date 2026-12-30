import { installedAnalyticsKey } from "@vite-hub/internal/runtime/primitive-analytics"
import { mockEvent } from "h3"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { checkRateLimit } from "../src/index.ts"

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-22T12:00:55Z"), toFake: ["Date"] })
})

afterEach(() => {
  vi.useRealTimers()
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
  expect(track.mock.calls).toEqual([["vitehub.rate_limited", { name: "analytics-search" }, { event }]])
  await check("user-2")
  await check("user-2")
  expect(track).toHaveBeenCalledTimes(2)
})

it("records a client again after the window resets", async () => {
  const track = vi.fn()
  Reflect.set(globalThis, installedAnalyticsKey, { track })
  const event = mockEvent("https://example.com/search")
  const refuse = async () => {
    for (let call = 0; call < 2; call++) await checkRateLimit(event, "analytics-reset", { key: "user-1", limit: 1, window: "1m" })
  }
  await refuse()
  vi.setSystemTime(Date.parse("2026-12-22T12:01:01Z"))
  await refuse()
  expect(track).toHaveBeenCalledTimes(2)
})

it.each(["sliding-window", "token-bucket"] as const)("waits for the %s reset across a minute boundary", async (algorithm) => {
  const track = vi.fn()
  Reflect.set(globalThis, installedAnalyticsKey, { track })
  const event = mockEvent("https://example.com/search")
  const check = () => checkRateLimit(event, `analytics-${algorithm}`, { algorithm, key: "user-1", limit: 1, window: "1m" })
  await check()
  await check()
  vi.setSystemTime(Date.parse("2026-12-22T12:01:01Z"))
  expect((await check())[0]?.code).toBe("RATE_LIMIT_LIMITED")
  expect(track).toHaveBeenCalledTimes(1)
  vi.setSystemTime(Date.parse("2026-12-22T12:01:56Z"))
  await check()
  await check()
  expect(track).toHaveBeenCalledTimes(2)
})

it("stops recording at 120 events in a minute", async () => {
  vi.setSystemTime(Date.parse("2026-12-22T12:10:00Z"))
  const track = vi.fn()
  Reflect.set(globalThis, installedAnalyticsKey, { track })
  const event = mockEvent("https://example.com/search")
  for (let client = 0; client < 130; client++) {
    for (let call = 0; call < 2; call++) await checkRateLimit(event, "analytics-flood", { key: `user-${client}`, limit: 1, window: "1m" })
  }
  expect(track).toHaveBeenCalledTimes(120)
})
