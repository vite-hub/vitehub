// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest"

import { track, trackPageviews } from "../src/client.ts"

const sent: Array<{ name: string, url: string, referrer: string }> = []

beforeEach(() => {
  for (const method of ["pushState", "replaceState"]) Reflect.deleteProperty(history, method)
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.analytics.pageviews"))
  history.replaceState(null, "", "/")
  sent.length = 0
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body))
    throw new TypeError("blocked by an extension")
  }))
})

it("records a page view for each path, and none for a new query or a second call", () => {
  trackPageviews()
  trackPageviews()
  history.pushState(null, "", "/pricing")
  history.pushState(null, "", "/pricing?plan=pro")
  expect(sent.map(({ name, url }) => [name, new URL(url).pathname])).toEqual([["pageview", "/"], ["pageview", "/pricing"]])
  expect(sent[1]?.referrer).toBe(location.origin)
})

it("records a page view when a redirect replaces the path", () => {
  trackPageviews()
  history.replaceState(null, "", "/dashboard")
  history.replaceState(null, "", "/dashboard?tab=orders")
  expect(sent.map(({ url }) => new URL(url).pathname)).toEqual(["/", "/dashboard"])
})

it("does not throw when the request fails", async () => {
  expect(track("signup_opened", { plan: "pro" })).toBeUndefined()
  await Promise.resolve()
  expect(sent).toMatchObject([{ name: "signup_opened", props: { plan: "pro" } }])
})
