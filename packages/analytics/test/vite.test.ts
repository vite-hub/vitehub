import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "vitest"

import { hubAnalytics } from "../src/vite.ts"

import type { HubAnalyticsOptions } from "../src/vite.ts"

async function configure(options: HubAnalyticsOptions, command: "build" | "serve", app: object = {}) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-analytics-"))
  const plugin = hubAnalytics(options)
  const config = { base: "/docs/", root, ...app }
  const hook = Object(plugin.config)
  await hook.handler.call({}, config, { command, mode: "test" })
  const read = (name: string) => readFile(join(root, ".vitehub/nitro/analytics", name), "utf8")
  return { config, handler: await read("handler.mjs"), nitroPlugin: await read("plugin.mjs"), plugin, root }
}

it("records in the Database by default", async () => {
  const { config, handler, nitroPlugin } = await configure({ retention: "30d" }, "serve")
  expect(nitroPlugin).toContain('createDriver(() => useDatabase().db, {"retention":"30d"})')
  expect(handler).not.toContain("auth")
  expect(JSON.stringify(config)).toContain("/_vitehub/analytics")
  expect(config).toMatchObject({ define: { __VITEHUB_APP_BASE_URL__: JSON.stringify("/docs/") } })
})

it("keeps the events of vite dev in memory for a hosted platform, unless remote is on", async () => {
  expect((await configure({ driver: "posthog" }, "serve")).nitroPlugin).toContain("drivers/memory")
  expect((await configure({ driver: "posthog", remote: true }, "serve")).nitroPlugin).toContain("drivers/posthog")
  expect((await configure({ driver: "posthog" }, "build")).nitroPlugin).toContain("drivers/posthog")
})

it("imports a driver module of the app, in dev too", async () => {
  for (const command of ["serve", "build"] as const) {
    const { nitroPlugin, root } = await configure({ driver: "./server/my-analytics.ts" }, command)
    expect(nitroPlugin).toContain(JSON.stringify(join(root, "server/my-analytics.ts")))
  }
})

it("adds page views to index.html unless they are off", () => {
  expect(hubAnalytics().transformIndexHtml.handler()).toMatchObject([{ children: expect.stringContaining("trackPageviews()") }])
  expect(hubAnalytics({ pageviews: false }).transformIndexHtml.handler()).toEqual([])
})

it("refuses an unknown driver and a retention that is not a duration", () => {
  // @ts-expect-error -- the test passes a driver that the types refuse.
  expect(() => hubAnalytics({ driver: "mixpanel" })).toThrow("mixpanel")
  // @ts-expect-error -- the test passes a retention that the types refuse.
  expect(() => hubAnalytics({ retention: "soon" })).toThrow("retention")
})

it("adds an Analytics Engine dataset with the name of the app, or uses the binding of the app", async () => {
  const { config, nitroPlugin } = await configure({ driver: "cloudflare" }, "build")
  expect(config).toMatchObject({ nitro: { cloudflare: { wrangler: { analytics_engine_datasets: [{ binding: "ANALYTICS", dataset: "app_analytics" }] } } } })
  expect(nitroPlugin).toContain('createDriver(env, {"dataset":"app_analytics"})')
  const own = { nitro: { cloudflare: { wrangler: { analytics_engine_datasets: [{ binding: "ANALYTICS", dataset: "mine" }] } } } }
  expect((await configure({ driver: "cloudflare" }, "build", own)).nitroPlugin).toContain('{"dataset":"mine"}')
})
