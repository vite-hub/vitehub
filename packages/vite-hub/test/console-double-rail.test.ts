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
