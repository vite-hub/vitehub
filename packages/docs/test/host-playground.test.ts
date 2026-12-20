// @vitest-environment happy-dom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { flushPromises, mount } from "@vue/test-utils"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { expect, it, vi } from "vitest"
import * as vue from "vue"
import { compileScript, parse } from "vue/compiler-sfc"

import { Button, Icon } from "@vite-hub/ui"
import * as navigation from "../src/navigation.ts"

const NuxtLink = vue.defineComponent({ props: { to: String }, setup: (props, { slots }) => () => vue.h("a", { href: props.to }, slots.default?.()) })
const imports: Record<string, unknown> = {
  vue,
  "@vite-hub/ui": { Button, Icon },
  "@ui-sdk/vue/toast": {},
  "#components": { NuxtLink },
  "#docs/navigation": navigation,
  "#docs/shell": { ownsApp: false, articleLayout: "docs-article", embed: { header: false, rail: false, search: "host" } },
}

function loadSfc(filename: string, globals: Record<string, unknown> = {}) {
  const script = compileScript(parse(readFileSync(filename, "utf8"), { filename }).descriptor, { id: filename, inlineTemplate: true }).content
  const { outputText } = transpileModule(script, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } })
  const exports: { default?: vue.Component } = {}
  runInNewContext(outputText, { ...vue, window, ...globals, exports, require: (id: string) => imports[id] })
  return exports.default!
}

const loadComponent = (name: string, globals: Record<string, unknown> = {}) => loadSfc(resolve(import.meta.dirname, "../runtime/app/components", `${name}.vue`), globals)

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
  const view = mount(loadSfc(resolve(import.meta.dirname, "../playground/host/app/app.vue"), { useDocsSearchResults: () => search, navigateTo }), {
    global: {
      components: {
        DocsAppShell: Shell,
        DocsFooterLinks: loadComponent("DocsFooterLinks", docs),
        NuxtLink: { template: "<a><slot /></a>" },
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
