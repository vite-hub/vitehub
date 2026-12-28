// @vitest-environment happy-dom
import { resolve } from "node:path"

import { flushPromises, mount } from "@vue/test-utils"
import { expect, it, vi } from "vitest"
import * as vue from "vue"

import { Button, Icon } from "@vite-hub/ui"
import * as navigation from "../src/navigation.ts"

import { loadRuntimeComponent, NuxtLinkStub } from "./support/vue-vm.ts"

const imports: Record<string, unknown> = {
  "@vite-hub/ui": { Button, Icon },
  "@ui-sdk/vue/toast": {},
  "#components": { NuxtLink: NuxtLinkStub },
  "#docs/navigation": navigation,
  "#docs/shell": { ownsApp: false, articleLayout: "docs-article", embed: { header: false, rail: false, search: "host" } },
}

const host = resolve(import.meta.dirname, "../playground/host/app")
const loadComponent = (name: string, globals: Record<string, unknown> = {}) => loadRuntimeComponent(`components/${name}.vue`, imports, globals)

const config = { site: { name: "Host" }, appBase: "/", socials: [{ label: "Discord", to: "https://chat.vitehub.dev" }], github: false }
const hit = { title: "Install", path: "/docs#install", section: "Docs", snippet: "" }
const toc = [{ id: "install", text: "Install", depth: 2, children: [] }]

async function mountHost() {
  const search = vi.fn(async () => [hit])
  const navigateTo = vi.fn()
  const docs = { useDocsConfig: () => config, useRoute: () => ({ path: "/docs", meta: {} }) }
  const Shell = loadComponent("DocsAppShell", {
    ...docs, provideDocsToaster: () => undefined, useDocsKitCss() {}, useHead() {}, useSeoMeta() {},
  })
  const Outline = loadComponent("DocsOutline")
  const view = mount(loadRuntimeComponent(resolve(host, "app.vue"), imports, { window, useDocsSearchResults: () => search, navigateTo }), {
    global: {
      components: {
        DocsAppShell: Shell,
        DocsFooterLinks: loadComponent("DocsFooterLinks", docs),
        NuxtLink: NuxtLinkStub,
        NuxtPage: { render: () => vue.h(Outline, { links: toc }) },
      },
      stubs: {
        AppHeader: { template: "<header id=docs-header />" },
        AppSearch: { template: "<div id=docs-search />" },
        ClientOnly: { template: "<div><slot /></div>" },
        DocsAssistant: true,
        DocsRail: { template: "<nav id=docs-rail />" },
      },
      mocks: { $route: { meta: {} } },
    },
  })
  return { view, search, navigateTo }
}

it("links the host home page to the embedded docs", () => {
  const home = mount(loadRuntimeComponent(resolve(host, "pages/index.vue"), imports, { useHead() {} }), {
    global: { components: { NuxtLink: NuxtLinkStub } },
  })
  expect(home.get("a").attributes("href")).toBe("/docs")
})

it("draws the host rail, the host footer links, and the docs outline", async () => {
  const { view } = await mountHost()
  expect(view.find('nav[aria-label="Host rail"]').exists()).toBe(true)
  expect(view.get('aside[aria-label="Host sidebar"] [aria-label="Discord"]').attributes("href")).toBe("https://chat.vitehub.dev")
  expect(view.get(".vh-docs-root a[href='#install']").text()).toBe("Install")
})

it("leaves the docs header, rail, and search out of the host", async () => {
  const { view } = await mountHost()
  expect(view.find("#docs-header").exists()).toBe(false)
  expect(view.find("#docs-rail").exists()).toBe(false)
  expect(view.find("#docs-search").exists()).toBe(false)
  expect(view.findAll('input[type="search"]')).toHaveLength(1)
})

it("searches the docs from the host search box and opens a result", async () => {
  const { view, search, navigateTo } = await mountHost()
  await view.get("input").setValue("install")
  await flushPromises()
  expect(search).toHaveBeenCalledWith("install", 5)
  await view.get('aside[aria-label="Host sidebar"] li a').trigger("click")
  expect(navigateTo).toHaveBeenCalledWith("/docs#install")
})

it("keeps results hidden when the search clears before the index loads", async () => {
  const { view, search } = await mountHost()
  const pending = Promise.withResolvers<typeof hit[]>()
  search.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([])
  const input = view.get("input")
  await input.setValue("install")
  await input.setValue("")
  await flushPromises()
  pending.resolve([hit])
  await flushPromises()
  expect(view.find('aside[aria-label="Host sidebar"] li a').exists()).toBe(false)
})
