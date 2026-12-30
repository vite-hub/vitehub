// @vitest-environment happy-dom
import { resolve } from "node:path"

import { mount } from "@vue/test-utils"
import { expect, it } from "vitest"
import * as vue from "vue"

import { createDocsManifest } from "../src/manifest.ts"
import * as navigation from "../src/navigation.ts"
import { loadRuntimeComponent, NuxtLinkStub } from "./support/vue-vm.ts"

const manifest = await createDocsManifest({ dir: resolve(import.meta.dirname, "fixtures/content"), base: "/docs" })
const icons = { rail: Object.fromEntries(manifest.sections.map(section => [section.id, "i-lucide-box"])), sections: {} }
const config = { categories: [], groups: [], icons, railExclude: [], start: undefined }

type Embed = { header: boolean, rail: boolean, search: "own" | "host" }

function loadComponent(name: string, embed: Embed, globals: Record<string, unknown> = {}) {
  return loadRuntimeComponent(`components/${name}.vue`, {
    "#docs/navigation": navigation,
    "#docs/shell": { ownsApp: false, articleLayout: "docs-article", embed },
    "@vite-hub/ui": { Icon: vue.defineComponent({ render: () => vue.h("i") }) },
    "@ui-sdk/vue/toast": {},
  }, globals)
}

const own: Embed = { header: true, rail: true, search: "own" }
const host: Embed = { header: false, rail: false, search: "host" }

function mountShell(embed: Embed) {
  const Shell = loadComponent("DocsAppShell", embed, {
    provideDocsToaster: () => undefined,
    useRoute: () => ({ path: "/docs", meta: {} }),
    useDocsConfig: () => ({ site: { name: "Docs" }, appBase: "/" }),
    useDocsKitCss() {},
    useHead() {},
    useSeoMeta() {},
  })
  return mount(Shell, {
    props: { layout: true },
    slots: { default: "<main id=page />" },
    global: {
      mocks: { $route: { meta: {} } },
      stubs: {
        AppHeader: { template: "<header id=header />" },
        AppSearch: { template: "<div id=search />" },
        ClientOnly: { template: "<div><slot /></div>" },
        DocsAssistant: true,
      },
    },
  })
}

it("draws the header and the search dialog when the app asks for them", () => {
  const view = mountShell({ header: true, rail: false, search: "own" })
  expect(view.find("#header").exists()).toBe(true)
  expect(view.find("#search").exists()).toBe(true)
  expect(view.find("#page").exists()).toBe(true)
  expect(view.get(".vh-docs-root").attributes("style") ?? "").not.toContain("--ui-header-height")
})

it("leaves the header and the search dialog to the host and frees the header height", () => {
  const view = mountShell(host)
  expect(view.find("#header").exists()).toBe(false)
  expect(view.find("#search").exists()).toBe(false)
  expect(view.find("#page").exists()).toBe(true)
  expect(view.get(".vh-docs-root").attributes("style")).toContain("--ui-header-height: 0px")
})

function mountSidebars(embed: Embed) {
  const Sidebars = loadComponent("DocsSidebars", embed, { useDocsConfig: () => config, useDocsManifest: () => manifest })
  return mount(Sidebars, {
    props: { panel: false },
    global: { stubs: { DocsRail: { template: "<nav id=rail />" }, DocsSidebarStrip: { template: "<div id=strip />" } } },
  })
}

it("draws the rail only when embed.rail is on", () => {
  expect(navigation.docsHasRail(manifest, icons, [], config)).toBe(true)
  expect(mountSidebars(own).find("#rail").exists()).toBe(true)
  expect(mountSidebars(host).find("#rail").exists()).toBe(false)
})

function mountLeftBody(embed: Embed) {
  const globals = {
    useRoute: () => ({ path: "/docs" }),
    useDocsManifest: () => manifest,
    useDocsConfig: () => config,
    useDocsIcons: () => ({ page: () => "i-lucide-file", section: () => "i-lucide-box" }),
    useDocsSection: () => vue.ref(null),
  }
  const Body = loadComponent("DocsAsideLeftBody", embed, globals)
  return mount(Body, {
    global: {
      components: {
        DocsSidebarPageLinks: loadComponent("DocsSidebarPageLinks", embed, globals),
        NuxtLink: NuxtLinkStub,
      },
    },
  })
}

it("lists every section in the sidebar when the rail is off", () => {
  expect(mountLeftBody(own).find('nav[aria-label="Docs pages"]').exists()).toBe(false)
  const nav = mountLeftBody(host).get("nav")
  expect(nav.attributes("aria-label")).toBe("Docs pages")
  expect(nav.text()).toContain(manifest.sections[0]!.title)
})
