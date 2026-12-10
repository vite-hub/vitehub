// @vitest-environment happy-dom
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { mount } from "@vue/test-utils"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import * as vue from "vue"
import { compileScript, parse } from "vue/compiler-sfc"

import * as primitiveRail from "../src/primitive-rail.ts"

const { TooltipProvider, TooltipRoot, TooltipTrigger } = createRequire(import.meta.resolve("@nuxt/ui"))("reka-ui") as Record<"TooltipProvider" | "TooltipRoot" | "TooltipTrigger", vue.Component>
const Tooltip = vue.defineComponent({
  props: { open: { type: Boolean, default: undefined }, disabled: Boolean, delayDuration: Number },
  emits: ["update:open"],
  setup: (props, { emit, slots }) => () => vue.h(TooltipRoot, {
    ...props,
    "onUpdate:open": (open: boolean) => emit("update:open", open),
  }, {
    default: ({ open }: { open: boolean }) => vue.h(TooltipTrigger, { asChild: true, "data-tooltip-open": String(open) }, slots.default),
  }),
})

function loadComponent(name: string, globals: Record<string, unknown> = {}) {
  const filename = resolve(import.meta.dirname, "../runtime/app/components", `${name}.vue`)
  const script = compileScript(parse(readFileSync(filename, "utf8"), { filename }).descriptor, { id: filename, inlineTemplate: true }).content
  const { outputText } = transpileModule(script, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } })
  const exports: { default?: vue.Component } = {}
  const imports: Record<string, unknown> = {
    vue,
    "#components": { NuxtLink: "a" },
    "#docs/primitive-rail": primitiveRail,
    "#docs/navigation": { docsRailEntries: () => [], docsStartPage: () => null },
    "../utils/docs-search": { prefetchDocsSearch: () => {} },
  }
  runInNewContext(outputText, { ...vue, ...globals, exports, require: (id: string) => imports[id] })
  return exports.default!
}

const DocsRailTooltip = loadComponent("DocsRailTooltip")

function mountRail(badge?: { label: string, tooltip: string }) {
  const context = {
    HTMLElement,
    ResizeObserver,
    useDocsConfig: () => ({ site: { name: "Docs", badge } }),
    useDocsSidebarToggle: () => ({ focusMounted() {}, toggle() {} }),
    useContentSearch: () => ({}),
    useDocsSection: () => vue.ref(null),
    useDocsManifest: () => ({}),
    useDocsIcons: () => ({}),
    useRoute: () => ({ path: "/docs" }),
    useDocsBrandLink: () => ({ href: "/docs" }),
  }
  const DocsRail = loadComponent("DocsRail", context)
  return mount(TooltipProvider, {
    attachTo: document.body,
    slots: { default: () => vue.h(DocsRail, { brand: true, toggle: "show" }) },
    global: {
      components: { DocsRailTooltip, UTooltip: Tooltip },
      mocks: { docsSidebarToggleIds: { show: "show-navigation" } },
      stubs: ["UIcon", "DocsAsideFooter", "DocsBrandMark"],
    },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("matchMedia", () => ({ matches: true }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each([0, 110])("closes or suppresses the Search tooltip when hover starts %i ms into the rail hover", async (offset) => {
  const view = mountRail()
  try {
    const rail = view.get(".vh-primitive-rail")
    const search = rail.get('[aria-label="Search docs"]')
    await rail.trigger("pointerenter", { pointerType: "mouse" })
    await vi.advanceTimersByTimeAsync(offset)
    await search.trigger("pointermove", { pointerType: "mouse" })
    await vi.advanceTimersByTimeAsync(150 - offset)
    expect(search.attributes("data-tooltip-open")).toBe(String(offset === 0))
    await vi.advanceTimersByTimeAsync(150)
    expect(rail.attributes("data-expanded")).toBe("")
    expect(search.attributes("data-tooltip-open")).toBe("false")
    await search.trigger("pointerleave", { pointerType: "mouse" })
    await rail.trigger("pointerleave", { pointerType: "mouse" })
    expect(search.attributes("data-tooltip-open")).toBe("false")
    await search.trigger("pointermove", { pointerType: "mouse" })
    await vi.advanceTimersByTimeAsync(150)
    expect(search.attributes("data-tooltip-open")).toBe("true")
  } finally {
    view.unmount()
  }
})

it("keeps the custom badge tooltip enabled when the rail expands", async () => {
  const view = mountRail({ label: "beta", tooltip: "About the beta" })
  try {
    const rail = view.get(".vh-primitive-rail")
    const brand = rail.get('[aria-label="Docs beta"]')
    await rail.trigger("pointerenter", { pointerType: "mouse" })
    await vi.advanceTimersByTimeAsync(200)
    await brand.trigger("pointermove", { pointerType: "mouse" })
    await vi.advanceTimersByTimeAsync(150)
    expect(rail.attributes("data-expanded")).toBe("")
    expect(brand.attributes("data-tooltip-open")).toBe("true")
  } finally {
    view.unmount()
  }
})
