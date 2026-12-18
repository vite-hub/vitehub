// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { PrimitiveRailLayout } from "@vite-hub/ui/primitive-rail"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { defineComponent, h, nextTick, ref } from "vue"
import { createMemoryHistory, createRouter } from "vue-router"
import { consoleSidebarLabels, consoleSidebarOpen, setConsoleSidebarOpen } from "../src/console/runtime/client/sidebar"
import { provideConsoleDashboard, type ConsoleDashboard } from "../src/console/runtime/components/console-dashboard"
import DashboardSidebar from "../src/console/runtime/components/console-dashboard-sidebar.vue"
import Sidebar from "../src/console/runtime/components/console-sidebar.vue"

const section = ref(false)
let dashboard: ConsoleDashboard
let narrow = false

const Shell = defineComponent(() => {
  dashboard = provideConsoleDashboard("double-rail-test", "rem")
  return () => h(PrimitiveRailLayout, { drawer: dashboard.sidebarDrawer.value, open: dashboard.sidebarOpen.value, "onUpdate:open": (value: boolean) => { dashboard.sidebarOpen.value = value } }, {
    rail: () => h(Sidebar, { homeHref: "/", homeLabel: "Apps", search: false }),
    default: () => section.value
      ? [h(DashboardSidebar, { id: "tables" }, () => h("button", { type: "button" }, "user")), h("main", "Rows")]
      : h("main", "Overview"),
  })
})

function mountShell() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:path(.*)*", component: { render: () => null } }] })
  return { router, wrapper: mount(Shell, { attachTo: document.body, global: { plugins: [router] } }) }
}

async function settle(): Promise<void> {
  await nextTick()
  await nextTick()
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width") ? narrow : true,
    addEventListener() {},
    removeEventListener() {},
  }))
})

afterEach(() => {
  section.value = false
  narrow = false
  setConsoleSidebarOpen(false)
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("keeps the Console sidebar on its icon rail while a page shows its own sidebar", async () => {
  setConsoleSidebarOpen(true)
  const { wrapper } = mountShell()
  try {
    expect(consoleSidebarOpen.value).toBe(true)

    section.value = true
    await settle()
    expect(wrapper.get(".vh-rail-layout__sidebar").text()).toBe("user")
    expect(consoleSidebarOpen.value).toBe(false)

    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }))
    expect(consoleSidebarOpen.value).toBe(true)
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }))
    expect(consoleSidebarOpen.value).toBe(false)
    expect(localStorage.getItem("vitehub-console:sidebar")).toBe("open")
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }))
    section.value = false
    await settle()
    expect(consoleSidebarOpen.value).toBe(true)
    section.value = true
    await settle()
    expect(consoleSidebarOpen.value).toBe(false)
  }
  finally { wrapper.unmount() }
  expect(consoleSidebarOpen.value).toBe(true)
})

it("shows the labels of the icon rail under the pointer", async () => {
  vi.useFakeTimers()
  section.value = true
  const { wrapper } = mountShell()
  try {
    await settle()
    const surface = wrapper.get(".vitehub-sidebar__surface")
    await surface.trigger("pointerenter", { pointerType: "mouse" })
    vi.advanceTimersByTime(250)
    await nextTick()
    expect(consoleSidebarLabels.value).toBe(true)
    expect(consoleSidebarOpen.value).toBe(false)
    expect(wrapper.get(".vitehub-sidebar").attributes("data-open")).toBeUndefined()
    expect(surface.attributes("data-open")).toBe("")

    await surface.trigger("pointerleave", { pointerType: "mouse" })
    expect(consoleSidebarLabels.value).toBe(false)
  }
  finally { wrapper.unmount() }
})

it("opens the sidebar of the page beside the icon rail on a narrow screen and closes it on a page change", async () => {
  narrow = true
  section.value = true
  setConsoleSidebarOpen(true)
  const { router, wrapper } = mountShell()
  try {
    await settle()
    expect(consoleSidebarOpen.value).toBe(true)
    const layout = wrapper.get(".vh-rail-layout")
    expect(layout.attributes("data-drawer")).toBe("")
    expect(layout.attributes("data-open")).toBeUndefined()

    dashboard.toggleSidebar()
    await settle()
    expect(layout.attributes("data-open")).toBe("")
    expect(wrapper.get(".vh-rail-layout__content").attributes("inert")).toBeDefined()

    await router.push("/databases/auth/session")
    await settle()
    expect(layout.attributes("data-open")).toBeUndefined()
    expect(dashboard.sidebarOpen.value).toBe(false)
  }
  finally { wrapper.unmount() }
})

it("stores the width of a section sidebar only after the person resizes it", async () => {
  const key = "double-rail-test-sidebar-tables"
  localStorage.removeItem(key)
  const Page = defineComponent(() => {
    provideConsoleDashboard("double-rail-test", "rem")
    return () => h(DashboardSidebar, { id: "tables", defaultSize: 13, minSize: 11, maxSize: 26, resizable: true }, () => "user")
  })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:path(.*)*", component: { render: () => null } }] })
  const wrapper = mount(Page, { attachTo: document.body, global: { plugins: [router] } })
  try {
    await settle()
    const root = wrapper.get("[data-slot='root']")
    const handle = wrapper.get("[data-slot='handle']")
    expect(root.attributes("style")).toContain("--width: 13rem")
    expect(localStorage.getItem(key) ?? "").not.toContain("size")

    document.documentElement.style.fontSize = "16px"
    root.element.getBoundingClientRect = () => new DOMRect(0, 0, 208, 600)
    await handle.trigger("mousedown", { clientX: 208 })
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 288 }))
    document.dispatchEvent(new MouseEvent("mouseup"))
    await settle()
    expect(root.attributes("style")).toContain("--width: 18rem")
    expect(localStorage.getItem(key)).toContain("\"size\":18")

    await handle.trigger("dblclick")
    await settle()
    expect(root.attributes("style")).toContain("--width: 13rem")
    expect(localStorage.getItem(key)).not.toContain("size")
  }
  finally {
    wrapper.unmount()
    document.documentElement.style.fontSize = ""
  }
})

it("keeps a stored width inside the limits of the sidebar that reads it", async () => {
  const key = "double-rail-test-sidebar-tables"
  localStorage.setItem(key, JSON.stringify({ size: 11, collapsed: false }))
  const Page = defineComponent(() => {
    provideConsoleDashboard("double-rail-test", "rem")
    return () => h(DashboardSidebar, { id: "tables", defaultSize: 15, minSize: 12, maxSize: 24, resizable: true }, () => "user")
  })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:path(.*)*", component: { render: () => null } }] })
  const wrapper = mount(Page, { attachTo: document.body, global: { plugins: [router] } })
  try {
    await settle()
    expect(wrapper.get("[data-slot='root']").attributes("style")).toContain("--width: 12rem")
  }
  finally {
    wrapper.unmount()
    localStorage.removeItem(key)
  }
})
