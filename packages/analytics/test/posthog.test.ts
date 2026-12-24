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
