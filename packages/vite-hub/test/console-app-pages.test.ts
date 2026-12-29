// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { afterEach, expect, it, vi } from "vitest"

import { operationRpcRequest, operationRpcResponse } from "./support/operation-rpc.ts"
import { autoUnmount, memoryRouter } from "./support/console-harness.ts"
import { setConsoleProject } from "../src/console/runtime/client/project.ts"
import { parseConsoleNavigation, seedConsoleNavigation } from "../src/console/runtime/client/sections.ts"
import AppPage from "../src/console/runtime/components/console-app-page.vue"
import Rail from "../src/console/runtime/components/console-rail.vue"
import { describeConsoleSectionRoutes } from "../src/console/runtime/sections.ts"

const sectionsBase = "/apps/sections"
const shop = { id: "shop", label: "Shop", icon: "i-lucide-store", description: "Shop", view: { kind: "console-app" as const, notice: "" } }
const props = { details: shop, entry: "orders", title: "Orders", sectionsBase }
const stubs = { ConsolePageHeader: true, ConsoleSearch: true, ConsoleState: true }

afterEach(() => {
  localStorage.removeItem("dashboard-sidebar-console-navigation")
  localStorage.removeItem("dashboard-sidebar-console-app-navigation")
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setConsoleProject({ origin: "", base: "" })
})

it("shows one rail entry per app and its pages in a second sidebar", async () => {
  localStorage.setItem("dashboard-sidebar-console-navigation", JSON.stringify({ collapsed: true }))
  const page = { icon: "i-lucide-file-text", view: { kind: "console-app" } }
  const app = { icon: "i-lucide-panels-top-left", view: { kind: "console-app", notice: "" } }
  const navigation = parseConsoleNavigation({
    sections: ["shop", "partners"],
    contributions: [
      { ...app, id: "shop", label: "Shop", description: "Shop", pages: [{ ...page, id: "orders", label: "Orders", index: true }, { ...page, id: "stock", label: "Stock" }] },
      { ...app, id: "partners", label: "Partners", description: "Partners", icon: "data:image/svg+xml,%3Csvg%2F%3E" },
    ],
  })
  seedConsoleNavigation(sectionsBase, navigation)
  const details = navigation.contributions.shop!
  const routes = describeConsoleSectionRoutes(details).map(route => route.redirect
    ? { name: route.name, path: route.path, redirect: route.redirect }
    : { name: route.name, path: route.path, component: AppPage, props: { details, entry: route.page ?? "orders", title: "Shop", sectionsBase } })
  const router = await memoryRouter(routes, "/shop/-/orders")
  const wrapper = autoUnmount(mount({ components: { Rail }, template: `<Rail active="shop" sections-base="${sectionsBase}" /><RouterView />` }, {
    global: {
      plugins: [router],
      stubs: { ...stubs, PrimitiveRailSidebar: { template: "<aside><slot /></aside>" }, ConsoleSidebar: { template: "<aside><slot /></aside>" }, ConsoleTooltip: { template: "<slot />" }, Icon: true },
    },
  }))
  await expect.poll(() => wrapper.find('[role="group"]').exists()).toBe(true)
  const apps = wrapper.get('[aria-label="Apps"]')
  expect(apps.findAll("button .vitehub-sidebar__label").map(label => label.text())).toEqual(["Shop", "Partners"])
  expect(apps.findAll(".vh-section-letter").map(letter => letter.text())).toEqual(["S"])
  expect(apps.get("img").attributes("src")).toBe("data:image/svg+xml,%3Csvg%2F%3E")

  expect(wrapper.get(".vitehub-console__nav").attributes("data-collapsed")).toBe("false")
  const pages = wrapper.get('nav[aria-label="Shop"]')
  expect(pages.findAll("a").map(link => link.text())).toEqual(["Orders", "Stock"])
  await pages.findAll("a")[1]!.trigger("click")
  await expect.poll(() => router.currentRoute.value.path).toBe("/shop/-/stock")
  expect(wrapper.get('nav[aria-label="Shop"] [aria-current="page"]').text()).toBe("Stock")
  expect(apps.get('[aria-current="page"] .vitehub-sidebar__label').text()).toBe("Shop")
})

it("does not fetch an app before the reader trusts a remote project", () => {
  setConsoleProject({ remote: true, origin: "", base: "/p/other" })
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const wrapper = autoUnmount(mount(AppPage, { props, global: { stubs } }))
  expect(wrapper.findComponent({ name: "ConsolePluginComponent" }).exists()).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

it("loads an async page without a list and binds reads and writes to the original project", async () => {
  const code = `export default ({ inject, h, ref }) => ({
    async setup() {
      const { call } = inject(Symbol.for("vitehub.console.app"))
      inject("capture")(call)
      const orders = await call("shop.orders")
      const label = ref(orders.label)
      async function pack() {
        await call("shop.pack", { id: orders.id })
        label.value = "Packed"
      }
      return () => h("button", { onClick: pack }, label.value)
    },
  })`
  vi.spyOn(URL, "createObjectURL").mockReturnValue("data:text/javascript," + encodeURIComponent(code))
  const requests: unknown[] = []
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const request = operationRpcRequest(_url, init.body)
    requests.push(request)
    const value = request.operation === "sections.viewer"
      ? { entry: "orders", section: "shop", code, css: "" }
      : { id: "tea", label: "Pack tea" }
    return operationRpcResponse(_url, { ok: true, value })
  })
  const capture = vi.fn<(call: (name: string) => Promise<unknown>) => void>()
  const wrapper = autoUnmount(mount(AppPage, { props, global: { provide: { capture }, stubs } }))
  await expect.poll(() => wrapper.text()).toContain("Pack tea")
  await wrapper.get("button").trigger("click")
  await expect.poll(() => wrapper.text()).toContain("Packed")
  expect(requests).toEqual([
    { operation: "sections.viewer", input: { section: "shop", entry: "orders" } },
    { operation: "shop.orders", input: {} },
    { operation: "shop.pack", input: { id: "tea" } },
  ])
  const call = capture.mock.calls[0]![0]
  const pending = call("shop.pack")
  setConsoleProject({ origin: "", base: "/p/other" })
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  await expect(call("shop.pack")).rejects.toMatchObject({ name: "AbortError" })
  expect(requests).toHaveLength(4)
  expect(requests.at(-1)).toEqual({ operation: "shop.pack", input: {} })
})
