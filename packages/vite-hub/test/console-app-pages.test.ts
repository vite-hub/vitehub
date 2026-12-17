// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { afterEach, expect, it, vi } from "vitest"
import { createMemoryHistory, createRouter } from "vue-router"

import { operationRpcRequest, operationRpcResponse } from "./support/operation-rpc.ts"
import { setConsoleProject } from "../src/console/runtime/client/project.ts"
import { parseConsoleNavigation, seedConsoleNavigation } from "../src/console/runtime/client/sections.ts"
import AppPage from "../src/console/runtime/components/console-app-page.vue"
import Rail from "../src/console/runtime/components/console-rail.vue"
import { describeConsoleSectionRoutes } from "../src/console/runtime/sections.ts"

const sectionsBase = "/apps/sections"
const props = { section: "shop", entry: "orders", title: "Orders", sectionsBase }
const stubs = { ConsolePageHeader: true, ConsoleSearch: true, ConsoleState: true }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setConsoleProject({ origin: "", base: "" })
})

it("shows one group per app, selects its index and highlights the page opened from the rail", async () => {
  const page = { icon: "i-lucide-file-text", view: { kind: "console-app" } }
  const shop = {
    id: "shop", label: "Shop", icon: "i-lucide-store", description: "Shop", view: { kind: "console-app", notice: "" },
    pages: [
      { ...page, id: "orders", label: "Orders", index: true },
      { ...page, id: "stock", label: "Stock" },
      { ...page, id: "hidden", label: "Hidden", view: { kind: "media-library" } },
    ],
  }
  const navigation = parseConsoleNavigation({ sections: ["shop"], contributions: [shop] })
  seedConsoleNavigation(sectionsBase, navigation)
  const routes = describeConsoleSectionRoutes(navigation.contributions.shop!).map(route => route.redirect
    ? { name: route.name, path: route.path, redirect: route.redirect }
    : { component: {}, name: route.name, path: route.path, meta: { consolePage: route.page } })
  const router = createRouter({ history: createMemoryHistory(), routes })
  await router.push("/shop/-/orders")
  expect(router.currentRoute.value.path).toBe("/shop")
  const wrapper = mount(Rail, {
    props: { active: "shop", sectionsBase },
    global: {
      plugins: [router],
      stubs: { ConsoleSidebar: { template: "<aside><slot /></aside>" }, ConsoleSectionIcon: true, ConsoleTooltip: { template: "<slot />" }, Icon: true },
    },
  })
  try {
    await expect.poll(() => wrapper.find('[role="group"]').exists()).toBe(true)
    const group = wrapper.get('[aria-label="Shop"]')
    const buttons = group.findAll("button")
    expect(buttons.map(button => button.text())).toEqual(["Orders", "Stock"])
    expect(group.get('[aria-current="page"]').text()).toBe("Orders")
    await buttons[1]!.trigger("click")
    await expect.poll(() => router.currentRoute.value.path).toBe("/shop/-/stock")
    expect(group.get('[aria-current="page"]').text()).toBe("Stock")
    await buttons[0]!.trigger("click")
    await expect.poll(() => router.currentRoute.value.path).toBe("/shop")
  } finally { wrapper.unmount() }
})

it("does not fetch an app before the reader trusts a remote project", () => {
  setConsoleProject({ remote: true, origin: "", base: "/p/other" })
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const wrapper = mount(AppPage, { props, global: { stubs } })
  try {
    expect(wrapper.findComponent({ name: "ConsolePluginComponent" }).exists()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  } finally { wrapper.unmount() }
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
  const wrapper = mount(AppPage, { props, global: { provide: { capture }, stubs } })
  try {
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
  } finally { wrapper.unmount() }
})
