import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createOperationRegistry } from "@vite-hub/internal/operations"

import { createMemoryAnalyticsDriver } from "../src/drivers/memory.ts"
import { createAnalytics, installAnalytics } from "../src/index.ts"
import { analyticsOperations } from "../src/operations.ts"

const registry = createOperationRegistry([{ operations: analyticsOperations }])
const access = { mode: "local", sections: "all" } as const

function call(name: string, input: unknown) {
  return registry.call(name, input, { app: { access, user: null }, caller: "cli" })
}

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-20T12:00:00Z"), toFake: ["Date"] })
  const instance = createAnalytics(createMemoryAnalyticsDriver())
  installAnalytics(instance)
  await instance.track("signup", { plan: "pro" })
  vi.setSystemTime(Date.parse("2026-12-22T12:00:00Z"))
  await instance.track("signup", { plan: "free" })
})
afterEach(() => { vi.useRealTimers() })

it.each([
  [{ since: "7d" }, 2],
  [{ since: "1d" }, 1],
  [{ since: "2026-12-20T00:00:00Z", until: "2026-12-21T00:00:00Z" }, 1],
])("counts the events of %j", async (input, value) => {
  expect(await call("analytics.query", input)).toMatchObject({ ok: true, output: [{ value }] })
})

it("lists the event names of a range", async () => {
  expect(await call("analytics.query", { by: "name", since: "1d" })).toMatchObject({ ok: true, output: [{ group: "signup", value: 1 }] })
})

it("explains a range that it cannot read", async () => {
  expect(await call("analytics.query", { since: "yesterday" })).toMatchObject({ ok: false })
})
