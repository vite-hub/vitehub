import { flushPromises } from "@vue/test-utils"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { memoryRouter, mountHeadless } from "./support/console-harness.ts"
import { tempDir } from "./support/temp-dir.ts"

import { analyticsConsoleSection, hubAnalytics } from "@vite-hub/analytics/vite"
import { describeViteHubConsoleSection } from "@vite-hub/internal/console"

import { discoverConsoleBuildCatalog, withConsoleDocumentEditorSections } from "../src/console/build.ts"
import { parseConsoleContributedSection, parseConsoleSectionContent } from "../src/console/runtime/definitions.ts"
import { analyticsChange, analyticsGroupLabel, analyticsPeriods, analyticsQueryInput, isAnalyticsUnsupported, readAnalytics } from "../src/console/runtime/client/analytics.ts"

import type { Component } from "vue"

import Analytics from "../src/console/runtime/components/console-analytics.vue"
import { operationRpcFetch, operationRpcRequest } from "./support/operation-rpc.ts"

interface AnalyticsState {
  chips: Array<{ clear: () => void, label: string, value: string }>
  error: unknown
  eventsInput: ReturnType<typeof analyticsQueryInput>
  series: object | undefined
  seriesError: unknown
  headline: Array<{ label: string, note: string, text: string }> | undefined
  metric: string
  pick: (field: string, value: string) => void
  recorded: boolean | undefined
}

interface AnalyticsInput {
  every?: string
  until: string
  where: Record<string, string>
}

const operation = vi.fn<(name: string, input: AnalyticsInput) => Promise<unknown>>()

beforeEach(() => {
  vi.stubGlobal("fetch", operationRpcFetch(async (input: string | URL | Request, init?: RequestInit) => {
    const request = operationRpcRequest(input, init?.body) as { input: AnalyticsInput, operation: string }
    return Response.json({ ok: true, value: await operation(request.operation, request.input) })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  operation.mockReset()
})

async function mountAnalytics(path = "/analytics") {
  const router = await memoryRouter([{ component: {}, path: "/analytics" }], path)
  const { state } = mountHeadless<AnalyticsState>(Analytics as Component, { definitionsBase: "", details: describeViteHubConsoleSection(analyticsConsoleSection), sectionsBase: "" }, { plugins: [router] })
  await vi.waitFor(() => expect(state.headline ?? state.error).toBeDefined())
  return { router, state }
}

function answer(current = 12, previous = 10, older = 10) {
  const earlier = (input: { until: string }) => Date.parse(input.until) < Date.now() - 3_600_000
  const oldest = (input: { until: string }) => Date.parse(input.until) < Date.now() - 31 * 86_400_000
  operation.mockImplementation(async (_name, input) => [{ value: oldest(input) ? older : earlier(input) ? previous : current }])
}

it("compares a day that is still running with the same part of an earlier day", () => {
  const now = Date.parse("2026-12-22T15:30:00Z")
  expect(analyticsPeriods("7d", now)).toEqual({
    before: { since: "2026-12-02T00:00:00.000Z", until: "2026-12-09T00:00:00.000Z" },
    current: { every: "day", since: "2026-12-16T00:00:00.000Z", until: "2026-12-22T15:30:00.000Z" },
    previous: { every: "day", since: "2026-12-09T00:00:00.000Z", until: "2026-12-15T15:30:00.000Z" },
  })
  expect(analyticsPeriods("24h", now).current).toEqual({ every: "hour", since: "2026-12-21T16:00:00.000Z", until: "2026-12-22T15:30:00.000Z" })
})

it("counts every metric over page views unless the page filters on another event", () => {
  const { current } = analyticsPeriods("7d", 0)
  expect(analyticsQueryInput("views", current, {}, undefined)).toMatchObject({ event: "pageview", metric: "events" })
  expect(analyticsQueryInput("views", current, { country: "ES" }, "signup")).toMatchObject({ event: "signup", metric: "events", where: { country: "ES" } })
  expect(analyticsQueryInput("visitors", current, {}, undefined)).toMatchObject({ event: "pageview", metric: "visitors" })
})

it("names a change and a ranking row in words", () => {
  expect([analyticsChange(12, 10), analyticsChange(5, 10), analyticsChange(10, 10), analyticsChange(10, 0)]).toEqual(["+20%", "−50%", "0%", undefined])
  expect([analyticsGroupLabel("referrer", null), analyticsGroupLabel("country", "ES"), analyticsGroupLabel("device", "mobile")]).toEqual(["Direct", "Spain", "Mobile"])
})

it("adds the section to the Console of an app with Analytics", async () => {
  const root = await tempDir("vitehub-console-analytics-")
  const discover = (plugins: unknown[]) => discoverConsoleBuildCatalog({ discoveryRoot: root, plugins: plugins as never, projectRoot: root, sections: ["env"] })
  expect(withConsoleDocumentEditorSections(["env"], await discover([]))).toEqual(["env"])
  const catalog = await discover([hubAnalytics()])
  const section = describeViteHubConsoleSection(analyticsConsoleSection)
  expect(withConsoleDocumentEditorSections(["env"], catalog)).toContain("analytics")
  expect(catalog.sectionOverrides?.analytics).toEqual(section)
  expect(parseConsoleContributedSection(JSON.parse(JSON.stringify(section)))).toEqual(section)
  expect(parseConsoleSectionContent({ kind: "analytics", section: "analytics" }, "analytics")).toEqual({ kind: "analytics" })
})

it("keeps the playground section equal to the owner section", async () => {
  const { playgroundAnalyticsSection } = await vi.importActual<{ playgroundAnalyticsSection: unknown }>("../../../playground/console/sections.ts")
  expect(playgroundAnalyticsSection).toEqual(describeViteHubConsoleSection(analyticsConsoleSection))
})

it("shows each number with its change from the period before", async () => {
  answer()
  const { state } = await mountAnalytics()
  expect(state.headline).toMatchObject([
    { label: "Visitors", note: "+20% from the 30 days before", text: "12" },
    { label: "Page views", text: "12" },
    { label: "Sessions", text: "12" },
  ])
})

it("shows no change when the store holds only a part of the period before", async () => {
  answer(90, 1, 0)
  const { state } = await mountAnalytics()
  expect(state.headline?.map(({ note, text }) => [note, text])).toEqual([["", "90"], ["", "90"], ["", "90"]])
})

it("filters every read of the page by a picked row, and keeps the filter in the address", async () => {
  answer()
  const { router, state } = await mountAnalytics()
  operation.mockClear()
  state.pick("country", "ES")
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ country: "ES" })
  expect(state.chips).toMatchObject([{ label: "Country", value: "Spain" }])
  await vi.waitFor(() => expect(operation).toHaveBeenCalled())
  const queries = operation.mock.calls.filter(([name, input]) => name === "analytics.query" && Date.parse(input.until) > Date.now() - 31 * 86_400_000)
  expect(queries.length).toBeGreaterThan(0)
  expect(queries.every(([, input]) => input.where.country === "ES")).toBe(true)
  state.pick("name", "signup")
  await vi.waitFor(() => expect(state.eventsInput.where).toEqual({ country: "ES" }))
  expect(state.eventsInput.event).toBeUndefined()
  state.chips[1]!.clear()
  await flushPromises()
  state.chips[0]!.clear()
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({})
})

it("tells an app without events from an app that failed to answer", async () => {
  answer(0, 0)
  expect((await mountAnalytics()).state.recorded).toBe(false)
  operation.mockRejectedValue(new Error("offline"))
  expect((await mountAnalytics()).state).toMatchObject({ error: expect.any(Error), recorded: undefined })
})

it("keeps the totals when only the chart fails, and clears the failure with the next chart", async () => {
  answer()
  const totals = operation.getMockImplementation()!
  operation.mockImplementation(async (name, input) => {
    if (input.every) throw new Error("offline")
    return await totals(name, input)
  })
  const { state } = await mountAnalytics()
  await vi.waitFor(() => expect(state.seriesError).toBeInstanceOf(Error))
  expect(state).toMatchObject({ error: undefined, series: undefined })
  operation.mockImplementation(totals)
  state.pick("country", "ES")
  await vi.waitFor(() => expect(state.series).toBeDefined())
  expect(state.seriesError).toBeUndefined()
})

it("tells a query that the driver cannot answer from a failed one", async () => {
  const failure = (code: string) => {
    vi.stubGlobal("fetch", operationRpcFetch(async (_input: string | URL | Request, _init?: RequestInit) => Response.json({ ok: false, code, message: "No.", status: 501 }, { status: 501 })))
    return readAnalytics({}, new AbortController().signal).catch((cause: unknown) => isAnalyticsUnsupported(cause))
  }
  expect(await failure("ANALYTICS_OPERATION_UNSUPPORTED")).toBe(true)
  expect(await failure("ANALYTICS_OPERATION_FAILED")).toBe(false)
})
