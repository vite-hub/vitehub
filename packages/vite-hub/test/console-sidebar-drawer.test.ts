// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { afterEach, expect, it, vi } from "vitest"
import { defineComponent, h, nextTick } from "vue"
import { createMemoryHistory, createRouter } from "vue-router"

vi.hoisted(() => vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener() {} })))

import { consoleSidebarOpen, setConsoleSidebarOpen } from "../src/console/runtime/client/sidebar"
import Rail from "../src/console/runtime/components/console-rail.vue"
import Sidebar from "../src/console/runtime/components/console-sidebar.vue"
import { autoUnmount } from "./support/console-harness.ts"

const Page = () => h("main", [h("span", { id: "vitehub-console-content", tabindex: -1 }, "Page content"), h("button", { type: "button" }, "Page action")])

function mountPage(rail: () => ReturnType<typeof h>) {
  const empty = { render: () => null }
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", name: "vitehub-console", component: empty }, { path: "/settings", name: "vitehub-console-app-settings", component: empty }] })
  autoUnmount(mount(defineComponent(() => () => [h("a", { class: "vitehub-console__skip-link", href: "#vitehub-console-content" }, "Skip to content"), h("div", [rail(), h(Page)])]), { attachTo: document.body, global: { plugins: [router] } }))
  return router
}

async function openDrawer(): Promise<HTMLElement> {
  const trigger = document.querySelector<HTMLElement>(".vitehub-sidebar-trigger")!
  trigger.click()
  await nextTick()
  await nextTick()
  expect(consoleSidebarOpen.value).toBe(true)
  expect(document.querySelector("main")!.inert).toBe(true)
  expect(document.querySelector<HTMLElement>(".vitehub-console__skip-link")!.inert).toBe(true)
  expect(document.querySelector(".vitehub-sidebar__surface")!.contains(document.activeElement)).toBe(true)
  return trigger
}

async function expectClosed(focused: Element | null): Promise<void> {
  await nextTick()
  await nextTick()
  expect(consoleSidebarOpen.value).toBe(false)
  expect(document.querySelector("main")!.inert).toBe(false)
  expect(document.querySelector<HTMLElement>(".vitehub-console__skip-link")!.inert).toBe(false)
  expect(document.activeElement).toBe(focused)
}

afterEach(() => {
  setConsoleSidebarOpen(false)
  document.body.replaceChildren()
})

it("keeps the page behind an open drawer out of reach and returns focus to the trigger on each close", async () => {
  mountPage(() => h(Sidebar, { homeHref: "/", homeLabel: "Apps", search: false }, () => h("button", { type: "button", class: "vitehub-sidebar__item" }, "Logs")))

  const trigger = await openDrawer()
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  await expectClosed(trigger)

  await openDrawer()
  document.querySelector<HTMLElement>(".vitehub-sidebar__scrim")!.click()
  await expectClosed(trigger)

  await openDrawer()
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "[", bubbles: true, cancelable: true }))
  await expectClosed(trigger)
})

it("moves focus to the new page when a row of the drawer opens it", async () => {
  const router = mountPage(() => h(Rail, { sectionsBase: "/sections" }))
  await router.push("/settings")
  await openDrawer()

  const overview = [...document.querySelectorAll<HTMLElement>(".vitehub-sidebar__item")].find(item => item.textContent?.includes("Overview"))!
  overview.click()
  await expectClosed(document.getElementById("vitehub-console-content"))
  await expect.poll(() => router.currentRoute.value.name).toBe("vitehub-console")
  expect(document.activeElement).toBe(document.getElementById("vitehub-console-content"))
})
