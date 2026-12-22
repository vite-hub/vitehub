import { expect, it, vi } from "vitest"

import { cloudflareFromEnv, createCloudflareAnalyticsDriver } from "../src/drivers/cloudflare.ts"
import { createPlausibleAnalyticsDriver } from "../src/drivers/plausible.ts"
import { createUmamiAnalyticsDriver } from "../src/drivers/umami.ts"
import { createAnalytics } from "../src/index.ts"

import type { AnalyticsQuery } from "../src/index.ts"

type Answer = (url: URL, body: string) => unknown

function platform(answer: Answer) {
  const calls: Array<{ url: URL, headers: Headers, body: string }> = []
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const call = { url: new URL(request.url), headers: request.headers, body: await request.text() }
    calls.push(call)
    const result = answer(call.url, call.body)
    return result instanceof Response ? result : Response.json(result)
  })
  return { calls, fetch }
}

const userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
const event = new Request("https://shop.example/pricing?utm_source=newsletter", { headers: { "user-agent": userAgent } })
const range = { since: new Date("2026-12-21T00:00:00Z"), until: new Date("2026-12-23T00:00:00Z") }

it("sends Plausible the browser of the visitor, and its own for an event without a request", async () => {
  const { calls, fetch } = platform(() => new Response("ok", { status: 202 }))
  const analytics = createAnalytics(createPlausibleAnalyticsDriver({ domain: "shop.example", fetch }))
  expect(await analytics.track("pageview", { plan: "pro", none: null }, { event })).toEqual([undefined, undefined])
  await analytics.track("job_done")
  expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ domain: "shop.example", name: "pageview", url: "https://shop.example/pricing?utm_source=newsletter", props: { plan: "pro" } })
  expect(calls.map(call => call.headers.get("user-agent"))).toEqual([userAgent, "Mozilla/5.0 (compatible; ViteHub)"])
})

it.each([
  ["Plausible", () => createPlausibleAnalyticsDriver({ domain: "shop.example", fetch: platform(() => new Response("ok", { status: 202, headers: { "x-plausible-dropped": "1" } })).fetch })],
  ["Umami", () => createUmamiAnalyticsDriver({ websiteId: "site", fetch: platform(() => ({ beep: "boop" })).fetch })],
])("returns an error when %s drops an event with an ok status", async (_, create) => {
  expect((await createAnalytics(create()).track("order_paid"))[0]).toMatchObject({ code: "ANALYTICS_OPERATION_FAILED" })
})

it("reads a series for each value from Plausible, and turns its labels into fields", async () => {
  const { calls, fetch } = platform((_, body) => ({
    results: body.includes("time:day")
      ? [{ dimensions: ["2026-12-22", "Mobile"], metrics: [2] }, { dimensions: ["2026-12-21", "(not set)"], metrics: [1] }]
      : [{ dimensions: ["Mobile"], metrics: [2] }, { dimensions: ["(not set)"], metrics: [1] }],
  }))
  const analytics = createAnalytics(createPlausibleAnalyticsDriver({ domain: "shop.example", apiKey: "key", fetch }))
  expect(await analytics.query({ ...range, by: "device", every: "day", where: { referrer: null } })).toEqual([undefined, [
    { time: "2026-12-21T00:00:00.000Z", group: "mobile", value: 0 },
    { time: "2026-12-22T00:00:00.000Z", group: "mobile", value: 2 },
    { time: "2026-12-21T00:00:00.000Z", group: null, value: 1 },
    { time: "2026-12-22T00:00:00.000Z", group: null, value: 0 },
  ]])
  expect(JSON.parse(calls[1]?.body ?? "")).toMatchObject({
    date_range: ["2026-12-21T00:00:00Z", "2026-12-22T23:59:59Z"],
    filters: [["is", "visit:referrer", ["Direct / None"]], ["is", "visit:device", ["Mobile", "(not set)"]]],
  })
})

it("reads every page of a long series from Plausible, and refuses one that is still longer", async () => {
  let total = 10_800
  const start = Date.parse("2026-11-01T00:00:00Z")
  const { fetch } = platform((_, body) => {
    const { dimensions, pagination: { limit, offset } } = JSON.parse(body)
    if (dimensions.length === 1) return { results: Array.from({ length: 15 }, (_, path) => ({ dimensions: [`/${path}`], metrics: [720] })) }
    return { results: Array.from({ length: Math.min(limit, total - offset) }, (_, index) => {
      const row = offset + index
      return { dimensions: [new Date(start + Math.floor(row / 15) * 3_600_000).toISOString().slice(0, 19).replace("T", " "), `/${row % 15}`], metrics: [1] }
    }) }
  })
  const analytics = createAnalytics(createPlausibleAnalyticsDriver({ domain: "shop.example", apiKey: "key", fetch }))
  const query = { by: "path", every: "hour", limit: 15, since: new Date(start), until: new Date(start + 720 * 3_600_000) } as const
  const [, rows] = await analytics.query(query)
  expect([rows?.length, rows?.filter(row => row.value === 1).length]).toEqual([10_800, 10_800])
  total = 60_000
  expect((await analytics.query(query))[0]).toMatchObject({ code: "ANALYTICS_RANGE_TOO_LARGE" })
})

it("finds when Plausible last saw a name that is not in the first page", async () => {
  const { fetch } = platform((_, body) => {
    const { dimensions, pagination: { offset } } = JSON.parse(body)
    if (dimensions.length === 1) return { results: [{ dimensions: ["pageview"], metrics: [10_000] }, { dimensions: ["signup"], metrics: [1] }] }
    return { results: offset === 0 ? Array.from({ length: 10_000 }, () => ({ dimensions: ["pageview", "2026-12-22 05:00:00"], metrics: [1] })) : [{ dimensions: ["signup", "2026-12-21 03:00:00"], metrics: [1] }] }
  })
  const analytics = createAnalytics(createPlausibleAnalyticsDriver({ domain: "shop.example", apiKey: "key", fetch }))
  const [, names] = await analytics.names(range)
  expect(names?.map(({ lastSeen, name }) => [name, new Date(lastSeen).toISOString()])).toEqual([["pageview", "2026-12-22T05:00:00.000Z"], ["signup", "2026-12-21T03:00:00.000Z"]])
})

it.each([
  ["Plausible", "Direct / None", (fetch: typeof globalThis.fetch) => createPlausibleAnalyticsDriver({ domain: "shop.example", apiKey: "key", fetch })],
  ["Analytics Engine", "", (fetch: typeof globalThis.fetch) => createCloudflareAnalyticsDriver({ accountId: "account", apiToken: "token", binding: { writeDataPoint: () => {} }, dataset: "shop", fetch })],
])("keeps a named group over the empty one on a tie in %s", async (_, empty, create) => {
  const { fetch } = platform((_, body) => {
    const limit = Number(/"limit":(\d+)|LIMIT (\d+)/.exec(body)?.slice(1).find(Boolean))
    const labels = [empty, "example.org"].slice(0, limit)
    return { results: labels.map(label => ({ dimensions: [label], metrics: [1] })), data: labels.map(label => ({ grouped: label, value: 1 })) }
  })
  expect(await createAnalytics(create(fetch)).query({ by: "referrer", limit: 1 })).toEqual([undefined, [{ group: "example.org", value: 1 }]])
})

it("refuses a series that Analytics Engine would cut", async () => {
  const { fetch } = platform(() => ({ data: Array.from({ length: 50_001 }, () => ({ grouped: "/", step: 0, value: 1 })) }))
  const analytics = createAnalytics(createCloudflareAnalyticsDriver({ accountId: "account", apiToken: "token", binding: { writeDataPoint: () => {} }, dataset: "shop", fetch }))
  expect((await analytics.query({ ...range, by: "path", every: "hour" }))[0]).toMatchObject({ code: "ANALYTICS_RANGE_TOO_LARGE" })
})

it("sends Umami a page view without a name, and the browser of the visitor in the body", async () => {
  const { calls, fetch } = platform(() => ({ sessionId: "1" }))
  const analytics = createAnalytics(createUmamiAnalyticsDriver({ websiteId: "site", fetch }))
  await analytics.track("pageview", {}, { event })
  expect(calls[0]?.url.href).toBe("https://cloud.umami.is/api/send")
  const { payload } = JSON.parse(calls[0]?.body ?? "")
  expect(payload).toMatchObject({ website: "site", hostname: "shop.example", url: "/pricing?utm_source=newsletter", userAgent, id: expect.stringMatching(/^[0-9a-f]{32}$/) })
  expect(payload).not.toHaveProperty("name")
})

it("splits a long range, because Umami answers in larger steps than asked", async () => {
  const { calls, fetch } = platform(url => ({ pageviews: [{ x: new Date(Number(url.searchParams.get("startAt"))).toISOString(), y: 1 }], sessions: [] }))
  const analytics = createAnalytics(createUmamiAnalyticsDriver({ websiteId: "site", apiKey: "key", endpoint: "https://umami.example/", fetch }))
  const [, rows] = await analytics.query({ event: "pageview", every: "hour", since: new Date("2026-11-10T06:00:00Z"), until: new Date("2026-12-20T00:00:00Z") })
  expect(rows?.filter(row => row.value).map(row => row.time)).toEqual(["2026-11-10T06:00:00.000Z", "2026-12-08T00:00:00.000Z"])
  expect(calls[0]?.url.pathname).toBe("/api/websites/site/pageviews")
  expect(calls[0]?.headers.get("authorization")).toBe("Bearer key")
})

it.each<AnalyticsQuery>([
  { metric: "users" },
  { by: "path", every: "day" },
  { metric: "sessions", every: "day" },
  { event: "order_paid", by: "path" },
  { event: "order_paid", by: "props.plan", metric: "visitors" },
  { where: { path: null } },
  { where: { path: "/a,b" } },
  { where: { "props.plan": "pro" } },
])("refuses what Umami has no answer for: %j", async (query) => {
  const { fetch } = platform(() => ({}))
  const analytics = createAnalytics(createUmamiAnalyticsDriver({ websiteId: "site", apiKey: "key", fetch }))
  expect((await analytics.query(query))[0]).toMatchObject({ code: "ANALYTICS_OPERATION_UNSUPPORTED" })
  expect(fetch).not.toHaveBeenCalled()
})

it("stores and asks for a value with a quote in Analytics Engine without writing the quote", async () => {
  const { calls, fetch } = platform(() => ({ data: [{ grouped: "it%27s 100%25", value: "3" }, { grouped: "", value: 1 }] }))
  vi.stubGlobal("fetch", fetch)
  const writeDataPoint = vi.fn()
  const env = { ANALYTICS: { writeDataPoint }, CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_API_TOKEN: "token" }
  const analytics = createAnalytics(cloudflareFromEnv(env, { dataset: "shop_analytics" }))
  await analytics.track("order_paid", { plan: "it's 100%", none: null }, { event })
  const point = writeDataPoint.mock.calls[0]?.[0]
  expect(point.blobs.at(-1)).toBe("\x1Fplan\x1Eit%27s 100%25\x1F")
  expect(point.indexes).toEqual([point.blobs[11]])
  expect(await analytics.query({ by: "props.plan", where: { "props.plan": "it's 100%" } })).toEqual([undefined, [{ group: "it's 100%", value: 3 }, { group: null, value: 1 }]])
  expect(calls[0]?.body).toContain("= 'it%27s 100%25'")
  expect((await analytics.track("order_paid", Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`p${index}`, "x".repeat(1000)]))))[0]).toMatchObject({ code: "ANALYTICS_EVENT_INVALID" })
  expect(() => cloudflareFromEnv({}, { dataset: "shop_analytics" })).toThrow("ANALYTICS")
  vi.unstubAllGlobals()
})
