// @vitest-environment happy-dom
import { Button, Icon, SidebarFooter, Tooltip } from "@vite-hub/ui"
import { mount } from "@vue/test-utils"
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest"
import * as vue from "vue"

import * as primitiveRail from "../src/primitive-rail.ts"
import { loadRuntimeComponent, NuxtLinkStub } from "./support/vue-vm.ts"

function loadComponent(name: string, globals: Record<string, unknown> = {}) {
  return loadRuntimeComponent(`components/${name}.vue`, {
    "@vite-hub/ui": { Button, Icon, SidebarFooter, Tooltip },
    "#components": { NuxtLink: NuxtLinkStub },
    "#docs/primitive-rail": primitiveRail,
    "#docs/navigation": { docsRailEntries: () => [], docsStartPage: () => null },
    "../composables/headerActions": { docsFilesFooterKey: Symbol(), useDocsHeaderActionsTarget: () => vue.ref(null) },
    "../utils/docs-search": { prefetchDocsSearch: () => {} },
  }, globals)
}

function mountRail(badge?: { label: string, tooltip: string, to?: string }, labeled = false) {
  const DocsRail = loadComponent("DocsRail", {
    HTMLElement,
    ResizeObserver,
    useDocsConfig: () => ({ site: { name: "Docs", badge } }),
    useDocsSidebarToggle: () => ({ focusMounted() {}, toggle() {} }),
    useDocsSearchOpen: () => vue.ref(false),
    useDocsSection: () => vue.ref(null),
    useDocsManifest: () => ({}),
    useDocsIcons: () => ({}),
    useRoute: () => ({ path: "/docs" }),
    useDocsBrandLink: () => ({ to: "/docs" }),
  })
  const view = mount(DocsRail, {
    attachTo: document.body,
    props: { brand: true, labeled, toggle: "show" },
    global: {
      mocks: { docsSidebarToggleIds: { show: "show-navigation" } },
      stubs: ["DocsAsideFooter", "DocsBrandMark"],
    },
  })
  onTestFinished(() => { view.unmount() })
  return view
}

function openTooltip() {
  return document.querySelector('[data-slot="tooltip-content"][data-open]')?.textContent
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("matchMedia", () => ({ matches: true }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("keeps the docs links and theme control when the sidebar collapses", async () => {
  const DocsAsideFooter = loadComponent("DocsAsideFooter", {
    useDocsConfig: () => ({
      site: { name: "Docs" },
      github: { url: "https://github.com/vite-hub/vitehub", stars: 1234 },
      socials: [{ label: "Discord", icon: "i-simple-icons-discord", to: "https://chat.vitehub.dev" }],
    }),
  })
  const view = mount(DocsAsideFooter, { global: { stubs: ["DocsColorModeButton"] } })
  onTestFinished(() => { view.unmount() })
  expect(view.get("a").text()).toBe("1.2K")
  await view.setProps({ stacked: true })
  const actions = view.get("[data-slot=sidebar-footer-actions][data-stacked]")
  expect(actions.get('[aria-label="Docs on GitHub, 1.2K stars"]').text()).toBe("")
  expect(actions.get('[aria-label="Discord"]').attributes("href")).toBe("https://chat.vitehub.dev")
  expect(actions.find("[data-slot=sidebar-footer-trailing] docs-color-mode-button-stub").exists()).toBe(true)
})

it.each([0, 110])("closes or suppresses the Search tooltip when hover starts %i ms into the rail hover", async (offset) => {
  const view = mountRail()
  const rail = view.get(".vh-primitive-rail")
  const search = rail.get('[aria-label="Search docs"]')
  await rail.trigger("pointerenter", { pointerType: "mouse" })
  await vi.advanceTimersByTimeAsync(offset)
  await search.trigger("pointerenter", { pointerType: "mouse" })
  await vi.advanceTimersByTimeAsync(150 - offset)
  if (offset === 0) expect(openTooltip()).toBe("Search docs")
  await vi.advanceTimersByTimeAsync(150)
  expect(rail.attributes("data-expanded")).toBe("")
  expect(openTooltip()).toBeUndefined()
  await search.trigger("pointerenter", { pointerType: "mouse" })
  await vi.advanceTimersByTimeAsync(150)
  expect(openTooltip()).toBeUndefined()
  await search.trigger("pointerleave", { pointerType: "mouse" })
  await rail.trigger("pointerleave", { pointerType: "mouse" })
  expect(openTooltip()).toBeUndefined()
  await search.trigger("pointerenter", { pointerType: "mouse" })
  await vi.advanceTimersByTimeAsync(150)
  expect(openTooltip()).toBe("Search docs")
})

it("keeps the custom badge tooltip enabled when the rail expands", async () => {
  const view = mountRail({ label: "beta", tooltip: "About the beta" })
  const rail = view.get(".vh-primitive-rail")
  const brand = rail.get('[aria-label="Docs beta"]')
  await rail.trigger("pointerenter", { pointerType: "mouse" })
  await vi.advanceTimersByTimeAsync(200)
  await brand.trigger("pointerenter", { pointerType: "mouse" })
  await vi.advanceTimersByTimeAsync(150)
  expect(rail.attributes("data-expanded")).toBe("")
  expect(brand.attributes("href")).toBe("/docs")
  expect(brand.get("span.vh-docs-rail-brand-badge").text()).toBe("beta")
  expect(openTooltip()).toBe("About the beta")
})

it.each([false, true])("links the badge separately from the brand in a rail with labeled=%s", async (labeled) => {
  const view = mountRail({ label: "beta", tooltip: "About the beta", to: "/releases" }, labeled)
  const rail = view.get(".vh-primitive-rail")
  if (!labeled) {
    expect(rail.find('a[href="/releases"]').exists()).toBe(false)
    await rail.trigger("pointerenter", { pointerType: "mouse" })
    await vi.advanceTimersByTimeAsync(200)
    expect(rail.attributes("data-expanded")).toBe("")
  }
  const brand = rail.get('a[href="/docs"]')
  const badge = rail.get('a[href="/releases"]')
  expect(brand.attributes("aria-label")).toBe("Docs")
  expect(badge.text()).toBe("beta")
  const slot = (link: Element) => link.closest("[data-slot=tooltip]")?.parentElement
  expect(brand.element.contains(badge.element)).toBe(false)
  expect(slot(badge.element)).toBe(slot(brand.element))
  await badge.trigger("pointerenter", { pointerType: "mouse" })
  await vi.advanceTimersByTimeAsync(150)
  expect(openTooltip()).toBe("About the beta")
})
