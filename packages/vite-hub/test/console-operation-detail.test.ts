// @vitest-environment happy-dom
import { parseConsoleViewer } from "../src/console/runtime/definitions.ts"
import { effectScope } from "vue"
import { useViewerTrust } from "../src/console/runtime/client/plugin-view.ts"
import { startConsoleProjects } from "../src/console/runtime/client/project-session.ts"
import { memoryProjectStorage } from "../src/console/runtime/client/projects.ts"
import { setConsoleProject } from "../src/console/runtime/client/project.ts"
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setConsoleProject({ origin: "", base: "" })
})

async function openReports(query = "", section: ConsoleContributedSection = details) {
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
    global: { provide: { theme: "graphite" }, plugins: [router], stubs: { ConsolePageHeader: true, ConsolePageToolbar: true, ConsoleSearch: true, Icon: true } },
  })
  unmount = () => wrapper.unmount()
  await expect.poll(() => wrapper.find("tbody, ol, output").exists() || wrapper.text().includes("Couldn't load this view")).toBe(true)
  return { wrapper, router }
}

const dialog = () => document.querySelector('[role="dialog"]')

describe("a plugin section", () => {
  const component = { ...details.view, detail: undefined, component: "reports/console" }
  const viewer = {
    section: "reports",
    entry: "reports/console",
    code: `export default ({ inject, h }) => ({
      props: ["items", "query"],
      setup(props) {
        const theme = inject("theme")
        return () => h("output", [theme, props.items[0].title, props.query].join(" "))
      }
    })`,
    css: ".fixture-viewer { color: red }",
  }

  it("loads an embedded project's viewer in the same Vue tree and updates the query locally", async () => {
    const section = parseConsoleContributedSection({ ...details, view: component })
    vi.spyOn(URL, "createObjectURL").mockReturnValue("data:text/javascript," + encodeURIComponent(viewer.code))
    const revoke = vi.spyOn(URL, "revokeObjectURL")
    request.mockResolvedValueOnce(rows).mockResolvedValueOnce(viewer)
    const { wrapper, router } = await openReports("?q=sales", section)
    expect(wrapper.get("output").text()).toBe("graphite Weekly sales sales")
    expect(document.head.textContent).toContain(".fixture-viewer")
    await router.replace("/reports?q=week")
    await expect.poll(() => wrapper.get("output").text()).toBe("graphite Weekly sales week")
    expect(request.mock.calls.map(call => call[0])).toEqual(["reports.list", "sections.viewer"])
    expect(revoke).toHaveBeenCalledOnce()
    unmount?.()
    unmount = undefined
    expect(document.head.textContent).not.toContain(".fixture-viewer")
  })

  it.each(["https://example.org/view", "reports/console"])("renders columns without requesting untrusted code for %s", async entry => {
    setConsoleProject({ remote: true, origin: "", base: "/p/other" })
    const section = parseConsoleContributedSection({ ...details, view: { ...component, component: entry } })
    request.mockResolvedValueOnce(rows)
    const { wrapper } = await openReports("", section)
    expect(wrapper.get("tbody").text()).toContain("Weekly sales")
    expect(request.mock.calls.map(call => call[0])).toEqual(["reports.list"])
  })

  it("remembers trust only for the same account, team and project link", () => {
    const options = { base: "", home: "/", navigate: vi.fn(), pageOrigin: "https://console.example.com", storage: memoryProjectStorage() }
    const projects = startConsoleProjects({ ...options, mode: "account" })
    const link = { id: "reports", url: "https://reports.example.com", publicKey: "first", keyVariable: null, label: null }
    const user = { id: "reader", name: "Reader", email: "reader@example.com" }
    const account = { user, teamId: "team", hasEmail: true, roles: [], teams: [], projects: [link] }
    setConsoleProject({ remote: true, origin: "", base: "/p/reports" })
    projects.current.value = { id: link.id, url: link.url }
    projects.account.value = account
    const scope = effectScope()
    try {
      const trust = scope.run(useViewerTrust)!
      expect(trust.enabled.value).toBe(false)
      trust.remember(true)
      expect(trust.enabled.value).toBe(true)
      for (const change of [
        { user: { ...user, id: "other" } }, { teamId: "other" }, { projects: [] },
        { projects: [{ ...link, publicKey: "second" }] }, { projects: [{ ...link, url: "https://other.example.com" }] },
      ]) {
        projects.account.value = { ...account, ...change }
        expect(trust.enabled.value).toBe(false)
        projects.account.value = account
        expect(trust.enabled.value).toBe(true)
      }
      trust.remember(false)
      expect(scope.run(useViewerTrust)?.enabled.value).toBe(false)
    } finally {
      scope.stop()
      startConsoleProjects({ ...options, mode: "embedded" })
    }
  })

  it("rejects a mismatched or oversized module before importing it", () => {
    for (const change of [{ entry: "other/console" }, { section: "other" }, { css: "é".repeat(512 * 1024) }, { code: 4 }]) {
      expect(parseConsoleViewer({ ...viewer, ...change }, viewer.section, viewer.entry)).toBeUndefined()
    }
  })

  it("retries a failed viewer without reading the list again", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("data:text/javascript," + encodeURIComponent(viewer.code))
    request.mockResolvedValueOnce(rows).mockResolvedValueOnce(null).mockResolvedValueOnce(viewer)
    const { wrapper } = await openReports("", { ...details, view: component })
    expect(wrapper.text()).toContain("Couldn't load this view")
    await wrapper.get("button").trigger("click")
    await expect.poll(() => wrapper.find("output").exists()).toBe(true)
    expect(request.mock.calls.map(call => call[0])).toEqual(["reports.list", "sections.viewer", "sections.viewer"])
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
