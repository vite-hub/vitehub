import { expect, it, vi } from "vitest"

import { createPostHogAnalyticsDriver, postHogFromEnv } from "../src/drivers/posthog.ts"
import { createAnalytics } from "../src/index.ts"

function platform(results: unknown[][] = [], status = 200) {
  const calls: Array<{ url: string, authorization: string | null, body: Record<string, never> }> = []
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push({ url: request.url, authorization: request.headers.get("authorization"), body: await request.json() })
    return status === 200 ? Response.json({ results }) : new Response("quota exceeded", { status })
  })
  return { calls, fetch }
}

const keys = { apiKey: "phc_key", personalApiKey: "phx_key", projectId: "7", endpoint: "https://eu.posthog.com/" }

it("records a page view with the names that PostHog dashboards read", async () => {
  const { calls, fetch } = platform()
  const instance = createAnalytics(createPostHogAnalyticsDriver({ ...keys, fetch }))
  const event = new Request("https://shop.example/pricing", { headers: { "cf-ipcountry": "ES" } })
  expect(await instance.track("pageview", { plan: "pro" }, { event })).toEqual([undefined, undefined])
  expect(calls).toMatchObject([{
    url: "https://eu.i.posthog.com/batch/",
    authorization: null,
    body: { api_key: "phc_key", batch: [{ event: "$pageview", properties: { plan: "pro", $pathname: "/pricing", $geoip_country_code: "ES", $process_person_profile: false } }] },
  }])
})

it("keeps a property of the app apart from the fields of ViteHub", async () => {
  const { calls, fetch } = platform()
  const instance = createAnalytics(createPostHogAnalyticsDriver({ ...keys, fetch }))
  await instance.track("signup", { $vitehub_user: "example", $set: "x", utm_source: "ad", plan: "pro" })
  const properties = Reflect.get(Object(calls[0]?.body.batch[0]), "properties")
  expect(properties).toMatchObject({ "props.$vitehub_user": "example", "props.$set": "x", "props.utm_source": "ad", plan: "pro" })
  for (const name of ["$vitehub_user", "$set", "utm_source"]) expect(properties).not.toHaveProperty([name])
  await instance.query({ by: "props.utm_source" })
  expect(JSON.stringify(calls[1]?.body)).toContain("properties.`props.utm_source`")
})

it("reads a ranking with the personal key, and escapes values in the query", async () => {
  const { calls, fetch } = platform([["/pricing", null, 3], [null, null, "1"]])
  const instance = createAnalytics(createPostHogAnalyticsDriver({ ...keys, fetch }))
  const result = await instance.query({ event: "pageview", metric: "visitors", by: "path", where: { "props.plan": "x' or 1=1 --\\" } })
  expect(result).toEqual([undefined, [{ group: "/pricing", value: 3 }, { group: null, value: 1 }]])
  expect(calls[0]).toMatchObject({ url: "https://eu.posthog.com/api/projects/7/query/", authorization: "Bearer phx_key" })
  expect(JSON.stringify(calls[0]?.body)).toContain(JSON.stringify("'x\\' or 1=1 --\\\\'").slice(1, -1))
})

it("refuses a series that PostHog would cut", async () => {
  const { fetch } = platform(Array.from({ length: 50_000 }, () => ["/", 0, 1]))
  const instance = createAnalytics(createPostHogAnalyticsDriver({ ...keys, fetch }))
  expect((await instance.query({ every: "hour" }))[0]).toMatchObject({ code: "ANALYTICS_RANGE_TOO_LARGE" })
})

it("only records events without a personal key", async () => {
  const instance = createAnalytics(postHogFromEnv({ POSTHOG_API_KEY: "phc_key" }))
  expect((await instance.query())[0]).toMatchObject({ code: "ANALYTICS_OPERATION_UNSUPPORTED" })
})

it("names the variable that is missing, and the answer of PostHog when it refuses", async () => {
  expect(() => postHogFromEnv({})).toThrow("POSTHOG_API_KEY")
  const { fetch } = platform([], 429)
  const [error] = await createAnalytics(createPostHogAnalyticsDriver({ ...keys, fetch })).query()
  expect(error).toMatchObject({ code: "ANALYTICS_OPERATION_FAILED" })
  expect(error?.why).toContain("HTTP 429 quota exceeded")
})

it("runs funnels with a single windowFunnel pass and parses step counts", async () => {
  const since = new Date("2026-12-20T00:00:00.000Z")
  const until = new Date("2026-12-21T00:00:00.000Z")
  const steps = ["pageview", "sign'up\\now", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10"]
  const { calls, fetch } = platform([[100, "42", 10, 5, 4, 3, 2, 1, 1, 0]])
  const instance = createAnalytics(createPostHogAnalyticsDriver({ ...keys, fetch }))
  const [error, result] = await instance.funnel({ since, until, steps })
  expect(error).toBeUndefined()
  expect(result).toEqual([
    { event: "pageview", visitors: 100 },
    { event: "sign'up\\now", visitors: 42 },
    { event: "s3", visitors: 10 },
    { event: "s4", visitors: 5 },
    { event: "s5", visitors: 4 },
    { event: "s6", visitors: 3 },
    { event: "s7", visitors: 2 },
    { event: "s8", visitors: 1 },
    { event: "s9", visitors: 1 },
    { event: "s10", visitors: 0 },
  ])
  const hogql = String(Reflect.get(Object(calls[0]?.body.query), "query"))
  expect(hogql.match(/\bfrom\s+events\b/gi)).toHaveLength(1)
  expect(hogql.match(/\bjoin\b/gi)).toBeNull()
  expect(hogql).toContain("windowFunnel(86400000)(_toUInt64(toUnixTimestamp64Milli(timestamp)), event = '$pageview', event = 'sign\\'up\\\\now'")
  expect(hogql).toContain("countIf(level >= 1)")
  expect(hogql).toContain("countIf(level >= 10)")
  expect(hogql).toContain("event in ('$pageview', 'sign\\'up\\\\now'")
  expect(hogql).toContain("properties.$vitehub_visitor is not null group by properties.$vitehub_visitor")
})

it("uses a one-millisecond PostHog funnel window and handles empty results", async () => {
  const since = new Date("2026-12-20T00:00:00.000Z")
  const until = new Date(since.getTime() + 1)
  const { calls, fetch } = platform([])
  const instance = createAnalytics(createPostHogAnalyticsDriver({ ...keys, fetch }))
  expect(await instance.funnel({ since, until, steps: ["pageview", "signup"] })).toEqual([undefined, [
    { event: "pageview", visitors: 0 },
    { event: "signup", visitors: 0 },
  ]])
  const hogql = String(Reflect.get(Object(calls[0]?.body.query), "query"))
  expect(hogql).toContain("windowFunnel(1)(_toUInt64(toUnixTimestamp64Milli(timestamp)), event = '$pageview', event = 'signup')")
})
