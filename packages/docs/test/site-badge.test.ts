// @vitest-environment happy-dom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { mount } from "@vue/test-utils"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { describe, expect, it } from "vitest"
import * as vue from "vue"
import { compileScript, parse } from "vue/compiler-sfc"

const LinkStub = vue.defineComponent({
  props: {
    to: { type: String, default: undefined },
    href: { type: String, default: undefined },
  },
  setup(props, { attrs, slots }) {
    return () => vue.h("a", { ...attrs, href: props.to ?? props.href }, slots.default?.())
  },
})

const TooltipStub = vue.defineComponent({
  props: {
    text: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    return () => vue.h("div", { "data-tooltip": props.text ?? "", "data-tooltip-disabled": String(props.disabled) }, slots.default?.())
  },
})

const HeaderStub = vue.defineComponent({
  setup(_, { slots }) {
    return () => vue.h("header", [slots.left?.(), slots.default?.(), slots.right?.()])
  },
})

function loadComponent(name: string, globals: Record<string, unknown>) {
  const filename = resolve(import.meta.dirname, "../runtime/app/components", `${name}.vue`)
  const script = compileScript(parse(readFileSync(filename, "utf8"), { filename }).descriptor, { id: filename, inlineTemplate: true }).content
  const { outputText } = transpileModule(script, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } })
  const exports: { default?: vue.Component } = {}
  const imports: Record<string, unknown> = {
    vue,
    "@vueuse/core": { useMediaQuery: () => vue.ref(false) },
    "#docs/navigation": {
      docsHomePath: () => "/docs",
      docsSidebarGroup: () => null,
      isDocsPath: () => false,
      normalizeDocsPath: (path: string) => path,
    },
    "../composables/headerActions": { useDocsHeaderActionsTarget: () => vue.ref(null) },
    "../utils/docs-search": { prefetchDocsSearch: () => {} },
  }
  runInNewContext(outputText, { ...vue, ...globals, exports, require: (id: string) => imports[id] })
  return exports.default!
}

function mountHeader(badge: { label: string, tooltip: string | null, to: string | null } | null) {
  const AppHeader = loadComponent("AppHeader", {
    useRoute: () => ({ path: "/" }),
    useDocsConfig: () => ({ appBase: "/", base: "/docs", github: false, site: { name: "ViteHub", badge }, socials: [], start: undefined }),
    useDocsManifest: () => ({}),
    useDocsBrandLink: () => ({ to: "/" }),
    useDocsShell: () => vue.ref(false),
    useError: () => vue.ref(null),
    withDocsTheme: (_name: string, ui: Record<string, unknown>) => ui,
  })
  return mount(AppHeader, {
    global: {
      components: {
        NuxtLink: LinkStub,
        UHeader: HeaderStub,
        ULink: LinkStub,
        UTooltip: TooltipStub,
      },
      mocks: {
        withDocsTheme: (_name: string, ui: Record<string, unknown>) => ui,
      },
      stubs: [
        "DocsBrandMark",
        "DocsHeaderActions",
        "LazyDocsSidebars",
        "UButton",
        "UColorModeButton",
        "UContentSearchButton",
        "UIcon",
        "Teleport",
      ],
    },
  })
}

function mountAsideTop(badge: { label: string, tooltip: string | null, to: string | null } | null) {
  const DocsAsideLeftTop = loadComponent("DocsAsideLeftTop", {
    useDocsConfig: () => ({ appBase: "/", groups: [], site: { name: "ViteHub", badge } }),
    useDocsBrandLink: () => ({ to: "/" }),
    useDocsManifest: () => ({}),
    useDocsSection: () => vue.ref(null),
    useDocsSidebarToggle: () => ({ toggle: () => {}, focusMounted: () => {} }),
  })
  return mount(DocsAsideLeftTop, {
    props: { brand: true },
    global: {
      components: {
        NuxtLink: LinkStub,
        UTooltip: TooltipStub,
      },
      mocks: { docsSidebarToggleIds: { hide: "hide-navigation" } },
      stubs: ["DocsBrandMark", "UContentSearchButton", "UIcon"],
    },
  })
}

describe("site.badge.to", () => {
  it("renders the header badge as a sibling link when to is set", () => {
    const view = mountHeader({ label: "v0.11.0", tooltip: "View ViteHub releases.", to: "/releases" })
    const links = view.findAll("a")
    expect(links.map(link => [link.attributes("href"), link.text().trim()])).toEqual([
      ["/", "ViteHub"],
      ["/releases", "v0.11.0"],
    ])
    expect(view.find("a a").exists()).toBe(false)
    expect(view.get("[data-tooltip]").attributes("data-tooltip")).toBe("View ViteHub releases.")
    expect(view.get("[data-tooltip]").attributes("data-tooltip-disabled")).toBe("false")
  })

  it("keeps the header badge inside the brand link when to is absent", () => {
    const view = mountHeader({ label: "alpha", tooltip: "Alpha build.", to: null })
    const links = view.findAll("a")
    expect(links.map(link => [link.attributes("href"), link.text().trim()])).toEqual([
      ["/", "ViteHubalpha"],
    ])
    expect(view.get("span.vh-brand-alpha").text()).toBe("alpha")
  })

  it("renders the sidebar brand badge as a sibling link when to is set", () => {
    const view = mountAsideTop({ label: "v0.11.0", tooltip: "View ViteHub releases.", to: "/releases" })
    const links = view.findAll("a")
    expect(links.map(link => [link.attributes("href"), link.text().trim()])).toEqual([
      ["/", "ViteHub"],
      ["/releases", "v0.11.0"],
    ])
    expect(view.find("a a").exists()).toBe(false)
    expect(view.get("[data-tooltip]").attributes("data-tooltip")).toBe("View ViteHub releases.")
  })

  it("keeps the sidebar brand badge inside the brand link when to is absent", () => {
    const view = mountAsideTop({ label: "alpha", tooltip: "Alpha build.", to: null })
    const links = view.findAll("a")
    expect(links.map(link => [link.attributes("href"), link.text().trim()])).toEqual([
      ["/", "ViteHubalpha"],
    ])
    expect(view.get("span.vh-docs-panel-brand-badge").text()).toBe("alpha")
  })
})
