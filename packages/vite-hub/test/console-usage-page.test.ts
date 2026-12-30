// @vitest-environment happy-dom
import type { Document, HTMLElement } from "happy-dom"
import { defineComponent, h, nextTick, reactive } from "vue"
import { afterEach, describe, expect, it, vi } from "vitest"

import { deferred, mountDomApp } from "./support/console-harness.ts"

const document: Document = Reflect.get(globalThis, "document")

const route = reactive({ name: "vitehub-console-usage", query: {} as Record<string, string> })
const replace = vi.fn(async ({ query }: { query: Record<string, string | undefined> }) => {
  route.query = Object.fromEntries(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined))
})
const responses: unknown[] = []
const requests: Array<Record<string, string> | undefined> = []

vi.mock("vue-router", () => ({ useRoute: () => route, useRouter: () => ({ replace }) }))
vi.mock("../src/console/runtime/components/console-icon.vue", async () => {
  const { defineComponent, h } = await import("vue")
  return { default: defineComponent({ setup(_props, { attrs }) { return () => h("span", attrs) } }) }
})
vi.mock("../src/console/runtime/client/request", () => ({
  ConsoleRequestError: class ConsoleRequestError extends Error {},
  requestConsole: async (base: string) => {
    if (base.endsWith("/status")) return { agents: [] }
    throw new Error(`unexpected request to ${base}`)
  },
  requestConsoleUsage: async (_base: string, options?: { query?: Record<string, string> }) => {
    requests.push(options?.query)
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response
  },
}))

import Usage from "../src/console/runtime/components/console-usage.vue"

function totals(overrides: Record<string, unknown> = {}) {
  return {
    cacheWriteTokens: 0, cacheWriteTokensAvailable: true, cachedInputTokens: 0, cachedInputTokensAvailable: true,
    costAvailable: true, costEstimated: false, costUsd: "0", pricedInvocations: 0, inputTokens: 0,
    inputTokensAvailable: true, invocations: 0, invocationsAvailable: true, outputTokens: 0, outputTokensAvailable: true,
    reasoningTokens: 0, reasoningTokensAvailable: true, totalTokens: 0, totalTokensAvailable: true,
    ...overrides,
  }
}

function summary(overrides: Record<string, unknown> = {}) {
  const missing = totals({ costAvailable: false, invocations: 1, totalTokens: 1_200, totalTokensAvailable: true })
  return {
    available: true, costSupported: true, agents: [], sessions: [], sessionCount: 0, runs: [], expensive: [],
    buckets: [
      { ...totals(), models: [], start: "2026-10-11T00:00:00.000Z" },
      { ...missing, models: [], start: "2026-10-12T00:00:00.000Z" },
    ],
    costAvailable: false, from: "2026-10-11T00:00:00.000Z", generatedAt: "2026-10-13T00:00:00.000Z", models: [],
    partial: true, resolution: "day", to: "2026-10-13T00:00:00.000Z", totals: missing,
    ...overrides,
  }
}

function session(id: string) {
  return { id, agent: "bot", status: "completed", at: "2026-10-12T14:05:09.000Z", models: [], partial: false, totals: totals() }
}

const passthrough = (tag: string) => defineComponent({ setup(_props, { attrs, slots }) { return () => h(tag, attrs, slots.default?.()) } })
const stubs = {
  RouterLink: passthrough("a"),
  UAlert: passthrough("div"),
  UBadge: passthrough("span"),
  UTooltip: passthrough("div"),
  UButton: defineComponent({
    props: { label: { default: undefined, type: String } },
    emits: ["click"],
    setup(props, { attrs, emit, slots }) { return () => h("button", { ...attrs, type: "button", onClick: () => emit("click") }, slots.default?.() ?? props.label) },
  }),
  UDashboardPanel: defineComponent({ setup(_props, { slots }) { return () => h("div", [slots.header?.(), slots.body?.()]) } }),
  UDashboardNavbar: defineComponent({ setup(_props, { slots }) { return () => h("header", slots.right?.()) } }),
  UTabs: defineComponent({
    props: { items: { required: true, type: Array }, modelValue: { required: true, type: String } },
    emits: ["update:modelValue"],
    setup(props, { attrs, emit, slots }) {
      return () => h("div", attrs, [
        ...(props.items as Array<{ label: string, slot: string, value: string }>).map(item =>
          h("button", { "aria-selected": String(item.value === props.modelValue), "data-tab": item.value, onClick: () => emit("update:modelValue", item.value), type: "button" }, item.label)),
        slots[props.modelValue]?.(),
      ])
    },
  }),
}

async function mount() {
  const { root } = mountDomApp(Usage, { base: "/_vitehub/api/usage" }, { components: stubs })
  await vi.waitFor(() => expect(root.querySelector("[data-tab]")).not.toBeNull())
  await vi.waitFor(() => expect(root.textContent).not.toContain("Loading session history"))
  return root
}

afterEach(() => {
  responses.length = 0
  requests.length = 0
  route.query = {}
  document.body.innerHTML = ""
})

describe("Console Usage page", () => {
  it("shows overlapping model session counts without a share percentage or bar", async () => {
    route.query = { metric: "sessions" }
    responses.push(summary({
      totals: totals({ invocations: 1 }),
      models: ["model-a", "model-b"].map(model => ({ ...totals({ invocations: 1, totalTokens: 10 }), model })),
    }))
    const root = await mount()
    const models = root.querySelector('[data-slot="usage-model-breakdown"]')!
    expect(models.textContent).toContain("model-a")
    expect(models.textContent).toContain("model-b")
    expect(models.textContent).not.toContain("%")
    expect(models.textContent).not.toContain("Share")
    expect(root.querySelector('[aria-label="Share by model"]')).toBeNull()
  })

  it("distinguishes Unknown agent from All agents", async () => {
    const data = summary({ agents: [{ ...totals({ invocations: 1 }), agent: "" }] })
    responses.push(data, data, data)
    const root = await mount()
    const buttons = root.querySelectorAll<HTMLElement>('[aria-labelledby="usage-filter-agents"] button')
    buttons[1]!.click()
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ window: "30d", agent: "" }))
    buttons[0]!.click()
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ window: "30d" }))
  })

  it("lists each Agent with its models, tokens and failed sessions", async () => {
    responses.push(summary({
      agents: [
        { ...totals({ cachedInputTokens: 640, inputTokens: 1_900, invocations: 2, outputTokens: 210 }), agent: "claude-code", errors: 1, models: ["claude-haiku-5-5", "claude-sonnet-5-5"] },
        { ...totals({ invocations: 1, inputTokens: 50, outputTokens: 5 }), agent: "bot" },
      ],
      sessions: [
        { ...session("b"), agent: "claude-code", models: ["claude-haiku-5-5", "claude-sonnet-5-5"] },
        { ...session("c"), models: ["gpt-5.6"] },
      ],
    }))
    const root = await mount()
    const rows = [...root.querySelectorAll('[data-slot="agents-overview"] tbody tr')].map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent?.trim()))
    expect(rows).toEqual([
      ["claude-code", "claude-haiku-5-5, claude-sonnet-5-5", "2", "1,900", "210", "640", "1"],
      ["bot", "gpt-5.6", "1", "50", "5", "0", "0"],
    ])
  })

  it("names the chart, gives it one tab stop, and lists values in a data table", async () => {
    responses.push(summary({ totals: totals({ costUsd: "0.5", invocations: 1, pricedInvocations: 1, totalTokens: 10 }), buckets: [
      { ...totals(), models: [], start: "2026-10-11T00:00:00.000Z" },
      { ...totals({ costUsd: "0.5", invocations: 1, pricedInvocations: 1 }), models: [], start: "2026-10-12T00:00:00.000Z" },
    ] }))
    const root = await mount()
    const chart = root.querySelector("[data-slot=line-chart]")!
    expect(chart.getAttribute("aria-label")).toBe("Daily spend")
    const [cursor, ...others] = chart.querySelectorAll("input, button, [tabindex]")
    expect(others).toHaveLength(0)
    expect(cursor!.getAttribute("aria-valuetext")).toBe("Oct 12, Spend $0.50")
    expect(document.getElementById(cursor!.getAttribute("aria-describedby")!)?.textContent).toContain("Peak $0.50 on Oct 12")
    const rows = [...root.querySelectorAll("[data-slot=usage-chart-data] tbody tr")].map(row => row.textContent)
    expect(rows).toEqual(["Oct 11$0.00", "Oct 12$0.50"])
  })

  it("shows unavailable cost as a distinct state with a token alternative, not as a $0.00 axis", async () => {
    responses.push(summary())
    const root = await mount()
    expect(root.querySelector("[data-slot=line-chart]")).toBeNull()
    const empty = root.querySelector("[data-slot=usage-chart-empty]")
    expect(empty?.getAttribute("data-state")).toBe("unavailable")
    expect(empty?.textContent).toContain("Spend is unavailable for this period")
    expect(empty?.textContent).not.toContain("$")
    const rows = [...root.querySelectorAll("[data-slot=usage-chart-data] tbody tr")].map(row => row.textContent)
    expect(rows).toEqual(["Oct 11$0.00", "Oct 12Unavailable"])
    ;[...empty!.querySelectorAll("button")].find(button => button.textContent === "Show tokens")!.click()
    await nextTick()
    expect(root.querySelector("[data-slot=line-chart]")).not.toBeNull()
  })

  it("offers to clear filters when no session matches, also on the Overview", async () => {
    route.query = { search: "nothing", status: "failed" }
    responses.push(summary({ available: false, totals: totals(), buckets: [] }), summary())
    const root = await mount()
    const empty = root.querySelector("[data-usage-empty=no-match]")
    expect(empty?.textContent).toContain("No sessions match these filters")
    ;[...empty!.querySelectorAll("button")].find(button => button.textContent === "Clear filters")!.click()
    expect(replace).toHaveBeenLastCalledWith({ query: {} })
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ window: "30d" }))
  })

  it("shows minute timestamps and moves focus to the history heading after a page change", async () => {
    responses.push(
      summary({ cursor: "next", sessionCount: 2, sessions: [session("first")] }),
      summary({ sessionCount: 2, sessions: [session("second")] }),
    )
    const root = await mount()
    root.querySelector<HTMLElement>("[data-tab=sessions]")!.click()
    await nextTick()
    const time = root.querySelector("time")!
    expect(time.textContent).toMatch(/^Oct 12, \d{1,2}:\d{2} [AP]M$/)
    expect(time.getAttribute("title")).toMatch(/2026 at \d{1,2}:\d{2}:\d{2} [AP]M/)
    const heading = root.querySelector<HTMLElement>("#session-history-heading")!
    heading.scrollIntoView = vi.fn()
    root.querySelector<HTMLElement>("button[aria-label='Next history page']")!.click()
    await vi.waitFor(() => expect(document.activeElement).toBe(heading))
    expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: "start" })
    expect(requests.at(-1)).toMatchObject({ cursor: "next" })
    expect(root.textContent).toContain("second")
  })
})

function modelTotals(model: string, overrides: Record<string, unknown> = {}) {
  return { ...totals(overrides), model }
}

describe("Console Usage model detail", () => {
  it("charts one model with zero for complete periods and unavailable for periods without evidence", async () => {
    const sonnet = modelTotals("sonnet", { invocations: 1, totalTokens: 40 })
    responses.push(summary({
      costSupported: false,
      models: [sonnet],
      totals: totals({ invocations: 3, totalTokens: 40, totalTokensAvailable: false }),
      buckets: [
        { ...totals({ invocations: 1, totalTokens: 40 }), models: [sonnet], start: "2026-10-11T00:00:00.000Z" },
        { ...totals({ invocations: 1, totalTokens: 9 }), models: [modelTotals("haiku", { invocations: 1, totalTokens: 9 })], start: "2026-10-12T00:00:00.000Z" },
        { ...totals({ invocations: 1, totalTokensAvailable: false }), models: [], start: "2026-10-13T00:00:00.000Z" },
      ],
    }))
    const root = await mount()
    root.querySelector<HTMLElement>("button[aria-label='sonnet usage details']")!.click()
    await vi.waitFor(() => expect(document.querySelector("[role=dialog] [data-slot=usage-model-detail]")).not.toBeNull())
    const detail = document.querySelector("[role=dialog] [data-slot=usage-model-detail]")!
    expect(detail.querySelector("[data-slot=line-chart]")?.getAttribute("aria-label")).toBe("sonnet daily tokens")
    expect(detail.textContent).toContain("UTC days")
    const rows = [...detail.querySelectorAll("[data-slot=usage-chart-data] tbody tr")].map(row => row.textContent)
    expect(rows).toEqual(["Oct 1140", "Oct 120", "Oct 13Unavailable"])
    expect(detail.querySelector("[data-slot=usage-chart-data] th")?.textContent).toBe("Period (UTC)")
  })
})

describe("Console Usage URL state", () => {
  it("restores section, metric, and breakdown from the query and keeps filters when they change", async () => {
    route.query = { breakdown: "time", metric: "tokens", search: "deploy", section: "sessions" }
    responses.push(summary({ sessions: [session("first")], sessionCount: 1 }))
    const root = await mount()
    expect(root.querySelector("#session-history-heading")).not.toBeNull()
    const requestCount = requests.length
    root.querySelector<HTMLElement>("[data-tab=overview]")!.click()
    expect(replace).toHaveBeenLastCalledWith({ query: { breakdown: "time", metric: "tokens", search: "deploy", section: undefined } })
    await nextTick()
    expect(root.querySelector("[aria-label='Usage metric'] [aria-pressed=true] .usage-headline__label")?.textContent).toBe("Tokens")
    expect(root.querySelector("[aria-label='Usage breakdown'] [aria-pressed=true]")?.textContent).toBe("Day")
    ;[...root.querySelectorAll<HTMLElement>("[aria-label='Usage metric'] button")].find(button => /spend/i.test(button.querySelector(".usage-headline__label")?.textContent ?? ""))!.click()
    expect(replace).toHaveBeenLastCalledWith({ query: { breakdown: "time", metric: "cost", search: "deploy" } })
    await nextTick()
    expect(requests).toHaveLength(requestCount)
  })

  it("ignores unknown query values and shows tokens when cost is not supported", async () => {
    route.query = { breakdown: "agent", metric: "cost", section: "settings" }
    responses.push(summary({ costSupported: false }))
    const root = await mount()
    expect([...root.querySelectorAll("[aria-label='Usage metric'] .usage-headline__label")].map(label => label.textContent)).toEqual(["Sessions", "Tokens"])
    expect(root.querySelector("[aria-label='Usage metric'] [aria-pressed=true] .usage-headline__label")?.textContent).toBe("Tokens")
    expect(root.querySelector("[aria-label='Usage breakdown'] [aria-pressed=true]")?.textContent).toBe("Model")
  })

  it("starts history from the first page when a filter changes and keeps the section", async () => {
    route.query = { section: "sessions" }
    const filtered = deferred<ReturnType<typeof summary>>()
    responses.push(
      summary({ cursor: "next", sessionCount: 2, sessions: [session("first")] }),
      summary({ sessionCount: 2, sessions: [session("second")] }),
      filtered.promise,
    )
    const root = await mount()
    root.querySelector<HTMLElement>("button[aria-label='Next history page']")!.click()
    await vi.waitFor(() => expect(root.textContent).toContain("second"))
    route.query = { ...route.query, status: "failed" }
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ status: "failed", window: "30d" }))
    expect(root.querySelector("[data-slot=session-history]")).toBeNull()
    filtered.resolve(summary({ sessionCount: 1, sessions: [session("failed")] }))
    await vi.waitFor(() => expect(root.querySelector("[data-slot=session-history]")?.textContent).toContain("failed"))
    expect(root.querySelector("#session-history-heading")).not.toBeNull()
    expect(root.querySelector("button[aria-label='Previous history page']")?.hasAttribute("disabled")).toBe(true)
  })

  it("keeps the headline while another period loads, so its digits roll from the old totals", async () => {
    route.query = { metric: "sessions" }
    const nextPeriod = deferred<ReturnType<typeof summary>>()
    const agent = (invocations: number) => ({ agent: "bot", ...totals({ invocations }) })
    responses.push(summary({ sessionCount: 1_204, agents: [agent(12)] }), nextPeriod.promise)
    const root = await mount()
    const value = root.querySelector(".usage-headline__value")
    const agentCount = () => root.querySelector('[title="bot"] + .usage-filters__count')?.textContent
    expect(value?.textContent).toBe("1,204")
    expect(agentCount()).toBe("12")
    route.query = { ...route.query, window: "7d" }
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ window: "7d" }))
    await nextTick()
    expect(root.querySelector(".usage-headline__value")).toBe(value)
    expect(value?.textContent).toBe("1,204")
    expect(root.querySelector(".usage-page__caption")?.textContent).toContain("Previous results · 30 days")
    expect(root.querySelector("#usage-ranked-heading")).toBeNull()
    expect(agentCount()).toBe("")
    nextPeriod.resolve(summary({ sessionCount: 1_342, agents: [agent(4)] }))
    await vi.waitFor(() => expect(value?.querySelector("[data-motion-copy]")?.textContent).toBe("1,342"))
    expect(agentCount()).toBe("4")
    expect(value?.querySelector("[data-motion-glyphs]")).not.toBeNull()
    expect(root.querySelector(".usage-headline__value")).toBe(value)
    expect(root.querySelector(".usage-page__caption")?.textContent).toContain("7 days")
    expect(root.querySelector(".usage-page__caption")?.textContent).not.toContain("Previous results")
  })

  it("drops the numbers of the last period when the next one fails to load", async () => {
    route.query = { metric: "sessions" }
    responses.push(summary({ sessionCount: 1_204 }), new Error("Usage is down"))
    const root = await mount()
    expect(root.querySelector(".usage-headline__value")).not.toBeNull()
    route.query = { ...route.query, window: "7d" }
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ window: "7d" }))
    await vi.waitFor(() => expect(root.querySelector("main")?.getAttribute("aria-busy")).toBe("false"))
    expect(root.querySelector(".usage-headline__value")).toBeNull()
  })
})
