// @vitest-environment happy-dom
import { h, inject } from "vue"
import { consolePluginViewsKey, type ConsolePluginView } from "../src/console/runtime/client/account-views.ts"
import { consoleComponents } from "../src/console/component-build.ts"
import { mount } from "@vue/test-utils"
import { createMemoryHistory, createRouter } from "vue-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { ConsoleContributedSection, ConsoleSpecDetail } from "../src/console/runtime/definitions.ts"
import { parseConsoleContributedSection } from "../src/console/runtime/definitions.ts"
import { fitsConsoleView } from "../src/console/runtime/components/console-view-spec.ts"
import { operationRpcFetch, operationRpcRequest } from "../../internal/test-utils/operation-rpc.ts"
import OperationDetail from "../src/console/runtime/components/console-operation-detail.vue"
import OperationView from "../src/console/runtime/components/console-operation-view.vue"

const request = vi.fn()

const detail: ConsoleSpecDetail = {
  kind: "spec", version: 1, operation: "reports.get",
  spec: {
    root: "body",
    elements: {
      body: { type: "Section", props: { title: { $state: "/summary" } }, children: ["values"] },
      values: { type: "Stack", props: {}, children: ["amount"], repeat: { statePath: "/metrics" } },
      amount: { type: "KeyValue", props: { label: { $item: "/name" }, value: { $item: "/count" } } },
    },
  },
}
const details = {
  id: "reports", description: "Published reports.", icon: "i-vitehub-bundle", label: "Reports",
  view: { kind: "operation-view", operation: "reports.list", columns: [{ label: "Title", key: "title" }], notice: "Published reports.", detail },
} satisfies ConsoleContributedSection
const rows = [{ id: "week", title: "Weekly sales" }]
const weekly = { summary: "Last week", metrics: [{ name: "Sales", count: 42 }] }

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  unmount = undefined
  request.mockReset()
  vi.unstubAllGlobals()
})

async function openReports(query = "", section: ConsoleContributedSection = details, views = new Map<string, ConsolePluginView>()) {
  vi.stubGlobal("fetch", operationRpcFetch(async (_url: string, init: RequestInit) => {
    const { operation, input } = operationRpcRequest(init.body)
    const value: unknown = await request(operation, input, init.signal)
    return value instanceof Response ? value : Response.json({ ok: true, value })
  }))
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/reports", component: OperationView }] })
  await router.push("/reports" + query)
  const wrapper = mount(OperationView, {
    attachTo: document.body,
    props: { details: section, definitionsBase: "/definitions", sectionsBase: "/sections" },
    global: { provide: { [consolePluginViewsKey]: views, theme: "graphite" }, plugins: [router], stubs: { ConsolePageHeader: true, ConsolePageToolbar: true, ConsoleSearch: true, Icon: true } },
  })
  unmount = () => wrapper.unmount()
  await expect.poll(() => wrapper.find("tbody, ol, output").exists() || wrapper.text().includes("Couldn't load this view")).toBe(true)
  return { wrapper, router }
}

const dialog = () => document.querySelector('[role="dialog"]')

describe("a plugin section", () => {
  const component = { ...details.view, detail: undefined, component: "reports/console" }
  const viewer = { setup() {
    const theme = inject("theme")
    return (props: { items: typeof rows, query: string }) => h("output", [theme, props.items[0]?.title, props.query].join(" "))
  }, props: ["items", "query"] }

  it("loads the installed Vue entry in the same app and passes reactive props without a second read", async () => {
    const section = parseConsoleContributedSection({ ...details, view: component })
    const load = vi.fn(async () => ({ default: viewer }))
    request.mockResolvedValueOnce(rows)
    const { wrapper, router } = await openReports("?q=sales", section, new Map([["reports", { entry: component.component, load }]]))
    expect(wrapper.get("output").text()).toBe("graphite Weekly sales sales")
    await router.replace("/reports?q=week")
    await expect.poll(() => wrapper.get("output").text()).toBe("graphite Weekly sales week")
    expect(load).toHaveBeenCalledOnce()
    expect(request.mock.calls.map(call => call[0])).toEqual(["reports.list"])
  })

  it.each(["https://example.org/view", "other/console", "reports/console"])("renders columns for an unregistered component %s", async entry => {
    const section = parseConsoleContributedSection({ ...details, view: { ...component, component: entry } })
    const load = vi.fn()
    request.mockResolvedValueOnce(rows)
    const { wrapper } = await openReports("", section, new Map([["other", { entry, load }], ["reports", { entry: "unrelated/console", load }]]))
    expect(wrapper.get("tbody").text()).toContain("Weekly sales")
    expect(load).not.toHaveBeenCalled()
  })

  it("contains load failures and retries without another RPC", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ default: viewer })
    request.mockResolvedValueOnce(rows)
    const { wrapper } = await openReports("", { ...details, view: component }, new Map([["reports", { entry: component.component, load }]]))
    expect(wrapper.text()).toContain("Couldn't load this view")
    await wrapper.get("button").trigger("click")
    await expect.poll(() => wrapper.find("output").exists()).toBe(true)
    expect(request).toHaveBeenCalledOnce()
  })

  it("rejects host configuration that does not name installed packages", () => {
    for (const config of ["{", "[]", '{"reports":"../viewer"}', '{"reports":"https://example.org/view"}', '{"a/b":"reports/console"}']) {
      expect(() => consoleComponents(config)).toThrow(/VITEHUB_CONSOLE_COMPONENTS/)
    }
  })

  it("shows fields under each entry without a second read or a dialog", async () => {
    const section = parseConsoleContributedSection({
      ...details,
      view: { ...details.view, detail: undefined, layout: "entries", columns: [...details.view.columns, { key: "summary", label: "Summary" }, { key: "notes", label: "Notes" }] },
    })
    expect(section?.view).toMatchObject({ layout: "entries" })
    request.mockResolvedValue([{ ...rows[0], summary: "First line\nSecond line" }])
    const { wrapper } = await openReports("?item=week", section)
    expect(wrapper.get("li h2").text()).toBe("Weekly sales")
    expect(wrapper.get("dt").text()).toBe("Summary")
    expect(wrapper.get("dd").text()).toBe("First line\nSecond line")
    expect(wrapper.findAll("dt")).toHaveLength(1)
    expect(wrapper.find("table").exists()).toBe(false)
    expect(dialog()).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("keeps the table when the detail is unknown, refers to another section or needs inspector tools", () => {
    expect(parseConsoleContributedSection(details)).toEqual(details)
    for (const invalid of [
      { ...detail, version: 2 },
      { ...detail, operation: "other.get" },
      { ...detail, spec: { root: "tools", elements: { tools: { type: "Tools", props: {} } } } },
    ]) {
      const parsed = parseConsoleContributedSection({ ...details, view: { ...details.view, detail: invalid } })
      expect(parsed?.view).toMatchObject({ operation: "reports.list" })
      expect(parsed?.view).not.toHaveProperty("detail")
    }
  })

  it("counts children across nested repeats before rendering", () => {
    const spec = structuredClone(detail.spec)
    spec.elements.body!.repeat = { statePath: "/metrics" }
    expect(fitsConsoleView(spec, { metrics: Array(22).fill(0) })).toBe(true)
    expect(fitsConsoleView(spec, { metrics: Array(23).fill(0) })).toBe(false)
  })

  it.each(["status", "datetime"] as const)("keeps the %s format inside the row button", async (format) => {
    request.mockResolvedValueOnce([{ id: "week", value: format === "status" ? "done" : 0 }])
    const { wrapper } = await openReports("", { ...details, view: { ...details.view, columns: [{ key: "value", label: "Value", format }] } })
    const button = wrapper.get("tbody button")
    if (format === "status") expect(button.text()).toBe("Done")
    else expect(button.get("time").attributes("datetime")).toBe("1970-01-01T00:00:00.000Z")
  })

  it("opens a row with item, shows the read result, and restores it with Back", async () => {
    request.mockResolvedValueOnce(rows).mockResolvedValue(weekly)
    const { router, wrapper } = await openReports("?thread=unrelated")
    expect(request).toHaveBeenCalledTimes(1)
    await wrapper.get("tbody button").trigger("click")
    await expect.poll(() => dialog()?.querySelector("dd")?.textContent).toBe("42")
    expect(wrapper.findComponent(OperationDetail).exists()).toBe(true)
    expect(dialog()?.textContent).toContain("Last week")
    expect(dialog()?.querySelector("dt")?.textContent).toBe("Sales")
    expect(router.currentRoute.value.query).toEqual({ item: "week", thread: "unrelated" })
    expect(request).toHaveBeenLastCalledWith("reports.get", { id: "week" }, expect.anything())
    dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click()
    await expect.poll(() => router.currentRoute.value.query).toEqual({ thread: "unrelated" })
    router.back()
    await expect.poll(() => dialog()?.textContent).toContain("Last week")
    expect(request).toHaveBeenCalledTimes(3)
  })

  it("aborts a stale read when the route changes, even when the response arrives late", async () => {
    let resolve!: (value: typeof weekly) => void
    const stale = new Promise<typeof weekly>(done => { resolve = done })
    request.mockResolvedValueOnce(rows).mockReturnValueOnce(stale).mockResolvedValue({ ...weekly, summary: "This month" })
    const { router } = await openReports("?item=week")
    await expect.poll(() => dialog()?.textContent).toContain("Loading details")
    const signal: AbortSignal = request.mock.calls[1]![2]
    await router.push("/reports?item=month")
    await expect.poll(() => dialog()?.textContent).toContain("This month")
    expect(signal.aborted).toBe(true)
    resolve(weekly)
    await stale
    expect(dialog()?.textContent).not.toContain("Last week")
  })

  it("leaves the table intact on a detail error and retries the same row", async () => {
    request.mockResolvedValueOnce(rows).mockResolvedValueOnce(Response.json({ ok: false, code: "CONSOLE_UNAVAILABLE", message: "Temporary failure", status: 503 }, { status: 503 })).mockResolvedValue(weekly)
    const { wrapper } = await openReports("?item=week")
    await expect.poll(() => dialog()?.textContent).toContain("Couldn't load details")
    expect(wrapper.get("tbody").text()).toContain("Weekly sales")
    const retry = Array.from(dialog()!.querySelectorAll("button")).find(button => button.textContent.includes("Try again"))
    retry!.click()
    await expect.poll(() => dialog()?.textContent).toContain("Last week")
    expect(request).toHaveBeenLastCalledWith("reports.get", { id: "week" }, expect.anything())
  })

  it("refuses a response over 256 KiB measured in UTF-8 bytes", async () => {
    request.mockResolvedValueOnce(rows).mockResolvedValue({ summary: "é".repeat(132_000) })
    await openReports("?item=week")
    await expect.poll(() => dialog()?.textContent).toContain("Detail view unavailable")
  })
})
