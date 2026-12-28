import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createMemoryAnalyticsDriver } from "../src/drivers/memory.ts"
import { analytics, createAnalytics, installAnalytics } from "../src/index.ts"
import { createAnalyticsHandler } from "../src/runtime.ts"

import type { AnalyticsDriver, AnalyticsEvent } from "../src/types.ts"

const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"

function recorder() {
  const events: AnalyticsEvent[] = []
  const driver: AnalyticsDriver = { ...createMemoryAnalyticsDriver(), write: async (added) => { events.push(...added) } }
  return { driver, events }
}

function browserRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://shop.example/_vitehub/analytics", {
    method: "POST",
    headers: { "content-type": "application/json", "origin": "https://shop.example", "sec-fetch-site": "same-origin", "user-agent": chrome, ...headers },
    body: JSON.stringify(body),
  })
}

const page = { name: "pageview", props: {}, url: "https://shop.example/pricing?utm_source=news&utm_medium=email&email=a@b.c", referrer: "https://www.google.com/search" }

beforeEach(() => { vi.useFakeTimers({ now: Date.parse("2026-12-22T12:00:00Z"), toFake: ["Date"] }) })
afterEach(() => { vi.useRealTimers() })

it("records a page view of the browser without the query or the address", async () => {
  const { driver, events } = recorder()
  installAnalytics(createAnalytics(driver))
  const response = await createAnalyticsHandler().fetch(browserRequest(page, { "cf-ipcountry": "ES" }))
  expect(response.status).toBe(204)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ name: "pageview", path: "/pricing", referrer: "google.com", source: "news", medium: "email", campaign: null, country: "ES", browser: "Chrome", os: "macOS", device: "desktop", user: null })
  expect(events[0]!.visitor).toMatch(/^[0-9a-f]{32}$/)
  expect(JSON.stringify(events)).not.toContain("a@b.c")
})

it("changes the visitor hash every day", async () => {
  const { driver, events } = recorder()
  const instance = createAnalytics(driver)
  const event = () => new Request("https://shop.example/", { headers: { "user-agent": chrome } })
  await instance.track("a", {}, { event: event() })
  await instance.track("a", {}, { event: event() })
  vi.setSystemTime(Date.parse("2026-12-23T00:00:01Z"))
  await instance.track("a", {}, { event: event() })
  expect(events[0]!.visitor).toBe(events[1]!.visitor)
  expect(events[2]!.visitor).not.toBe(events[0]!.visitor)
})

it("reuses the imported HMAC key within a UTC day and rotates it the next day", async () => {
  const { driver, events } = recorder()
  const salt = vi.spyOn(driver, "salt")
  const importKey = vi.spyOn(crypto.subtle, "importKey")
  try {
    const instance = createAnalytics(driver)
    const event = () => new Request("https://shop.example/", { headers: { "user-agent": chrome } })
    for (let index = 0; index < 5; index++) await instance.track("a", {}, { event: event() })
    expect(salt).toHaveBeenCalledTimes(1)
    expect(importKey).toHaveBeenCalledTimes(1)
    expect(new Set(events.slice(0, 5).map(item => item.visitor)).size).toBe(1)

    vi.setSystemTime(Date.parse("2026-12-23T00:00:01Z"))
    for (let index = 0; index < 3; index++) await instance.track("a", {}, { event: event() })
    expect(salt).toHaveBeenCalledTimes(2)
    expect(importKey).toHaveBeenCalledTimes(2)
    expect(new Set(events.slice(5).map(item => item.visitor)).size).toBe(1)
    expect(events[5]!.visitor).not.toBe(events[0]!.visitor)
  }
  finally {
    importKey.mockRestore()
  }
})

it("retries the daily salt after a transient failure", async () => {
  let calls = 0
  const events: AnalyticsEvent[] = []
  const instance = createAnalytics({
    name: "flaky",
    salt: async () => {
      calls++
      if (calls === 1) throw new Error("temporary")
      return "recovered-daily-salt"
    },
    write: async (added) => { events.push(...added) },
  })
  const request = new Request("https://shop.example/", { headers: { "user-agent": chrome } })
  expect((await instance.track("a", {}, { event: request }))[0]?.code).toBe("ANALYTICS_OPERATION_FAILED")
  expect((await instance.track("a", {}, { event: request }))[0]).toBeUndefined()
  expect(events).toHaveLength(1)
  expect(events[0]!.visitor).toMatch(/^[0-9a-f]{32}$/)
})

it("reads the signed-in user only for a request with a cookie", async () => {
  const { driver, events } = recorder()
  installAnalytics(createAnalytics(driver))
  const session = vi.fn(async () => ({ user: { id: "u1" } }))
  const handler = createAnalyticsHandler({ session })
  await handler.fetch(browserRequest(page))
  expect(session).not.toHaveBeenCalled()
  await handler.fetch(browserRequest(page, { cookie: "session=1" }))
  expect(events.map(event => event.user)).toEqual([null, "u1"])
})

it.each([
  ["another origin", browserRequest(page, { origin: "https://evil.example" }), 403],
  ["a cross-site request", browserRequest(page, { "sec-fetch-site": "cross-site" }), 403],
  ["a crawler", browserRequest(page, { "user-agent": "Googlebot/2.1" }), 204],
  ["a body that is not an event", browserRequest({ name: "x" }), 400],
  ["a property that is an object", browserRequest({ ...page, props: { a: {} } }), 400],
  ["an event name of ViteHub", browserRequest({ ...page, name: "vitehub.rate_limited" }), 400],
  ["a command of PostHog", browserRequest({ ...page, name: "$merge_dangerously", props: { alias: "victim" } }), 400],
  ["a large body", browserRequest({ ...page, url: "x".repeat(20_000) }), 413],
])("records nothing for %s", async (_, request, status) => {
  const { driver, events } = recorder()
  installAnalytics(createAnalytics(driver))
  expect((await createAnalyticsHandler().fetch(request)).status).toBe(status)
  expect(events).toHaveLength(0)
})

it("limits one address to 120 events a minute", async () => {
  installAnalytics(createAnalytics(recorder().driver))
  const handler = createAnalyticsHandler()
  const statuses = await Promise.all(Array.from({ length: 121 }, async () => (await handler.fetch(browserRequest(page))).status))
  expect(statuses.filter(status => status === 429)).toHaveLength(1)
})

it("takes the page of a server event from the page that sent the request", async () => {
  const { driver, events } = recorder()
  const instance = createAnalytics(driver)
  const request = new Request("https://shop.example/api/pay", { method: "POST", headers: { referer: "https://shop.example/checkout?id=1", "user-agent": chrome } })
  await instance.track("order_paid", { total: 42 }, { event: { req: request }, user: "u1" })
  await instance.track("report_sent")
  expect(events[0]).toMatchObject({ path: "/checkout", referrer: null, user: "u1", props: { total: 42 } })
  expect(events[1]).toMatchObject({ path: null, visitor: null, user: null })
})

it("keeps the write alive on a host with waitUntil", async () => {
  const waitUntil = vi.fn()
  const request = Object.assign(new Request("https://shop.example/"), { waitUntil })
  await createAnalytics(recorder().driver).track("a", {}, { event: request })
  expect(waitUntil).toHaveBeenCalledOnce()
})

it("adds a row with 0 for each day without events", async () => {
  const instance = createAnalytics(createMemoryAnalyticsDriver())
  await instance.track("a")
  const [error, rows] = await instance.query({ every: "day", since: "2d" })
  expect(error).toBeUndefined()
  expect(rows).toEqual([
    { time: "2026-12-20T00:00:00.000Z", value: 0 },
    { time: "2026-12-21T00:00:00.000Z", value: 0 },
  ].concat({ time: "2026-12-22T00:00:00.000Z", value: rows?.at(-1)?.value ?? -1 }))
})

it.each([
  [{ since: "soon" }, "since"],
  [{ since: new Date("2027-01-01") }, "before"],
  [{ by: "email" }, "email"],
  [{ by: "props.a\"b" }, "field"],
  [{ where: { "props.": 1 } }, "field"],
  [{ limit: 0 }, "limit"],
  [{ every: "hour", since: "365d" }, "steps"],
])("refuses the query %j", async (query, text) => {
  // @ts-expect-error -- the test passes values that the types refuse.
  const [error] = await createAnalytics(createMemoryAnalyticsDriver()).query(query)
  expect(error).toMatchObject({ code: "ANALYTICS_QUERY_INVALID" })
  expect(error?.why).toContain(text)
})

it("returns a coded error for a bad event, a failing driver, and a driver that cannot read", async () => {
  const failing = createAnalytics({ name: "broken", salt: async () => "s", write: async () => { throw new Error("down") } })
  expect((await failing.track(""))[0]?.code).toBe("ANALYTICS_EVENT_INVALID")
  expect((await failing.track("a", { list: [] as never }))[0]?.code).toBe("ANALYTICS_EVENT_INVALID")
  expect((await failing.track("a"))[0]).toMatchObject({ code: "ANALYTICS_OPERATION_FAILED", cause: new Error("down") })
  expect((await failing.query())[0]?.code).toBe("ANALYTICS_OPERATION_UNSUPPORTED")
})

it("counts the steps of a range that starts in the middle of one", async () => {
  const instance = createAnalytics(createMemoryAnalyticsDriver())
  const hours = (count: number, minutes: string) => ({ every: "hour", since: new Date(`2026-01-01T00:${minutes}:00Z`), until: new Date(Date.parse(`2026-01-01T00:${minutes}:00Z`) + count * 3_600_000) }) as const
  expect((await instance.query(hours(1000, "00")))[1]).toHaveLength(1000)
  expect((await instance.query(hours(1000, "30")))[0]).toMatchObject({ code: "ANALYTICS_QUERY_INVALID" })
})

it("says that Analytics is off before the server starts", async () => {
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.analytics.installed"))
  expect((await analytics.track("a"))[0]?.code).toBe("ANALYTICS_NOT_INSTALLED")
})

it("imports the daily HMAC key once per UTC day and recovers after a salt failure", async () => {
  const { driver, events } = recorder()
  let failOnce = true
  const salt = vi.fn(async (day: string) => {
    if (failOnce) {
      failOnce = false
      throw new Error("salt unavailable")
    }
    return `secret-${day}`
  })
  const importKey = vi.spyOn(crypto.subtle, "importKey")
  const instance = createAnalytics({ ...driver, salt })
  const makeRequest = () => new Request("https://shop.example/", { headers: { "user-agent": chrome, "cf-connecting-ip": "198.51.100.1" } })

  expect((await instance.track("a", {}, { event: makeRequest() }))[0]?.code).toBe("ANALYTICS_OPERATION_FAILED")
  for (let i = 0; i < 10; i++) {
    expect((await instance.track("a", {}, { event: makeRequest() }))[0]).toBeUndefined()
  }
  expect(salt).toHaveBeenCalledTimes(2)
  expect(importKey).toHaveBeenCalledTimes(1)
  expect(new Set(events.map(item => item.visitor)).size).toBe(1)

  vi.setSystemTime(Date.parse("2026-12-23T00:00:01Z"))
  expect((await instance.track("a", {}, { event: makeRequest() }))[0]).toBeUndefined()
  expect(salt).toHaveBeenCalledTimes(3)
  expect(importKey).toHaveBeenCalledTimes(2)
  expect(events.at(-1)!.visitor).not.toBe(events[0]!.visitor)
  importKey.mockRestore()
})
