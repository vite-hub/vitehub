// @vitest-environment happy-dom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { Empty } from "@vite-hub/ui"
import { flushPromises, mount } from "@vue/test-utils"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { describe, expect, it, vi } from "vitest"
import * as vue from "vue"
import { compileScript, parse } from "vue/compiler-sfc"

import * as navigation from "../src/navigation.ts"

import type { DocsSearchSection } from "../src/types.ts"

interface ShortcutEntry {
  usingInput?: boolean | string
  handler: () => void
}

interface SearchStubProps {
  shortcut?: string
  searchStatus?: string
  navigation: unknown[]
  search: (query: string, options?: { limit?: number }) => Promise<DocsSearchSection[]>
}

const searchUtilPath = resolve(import.meta.dirname, "../runtime/app/utils/docs-search.ts")
const appSearchPath = resolve(import.meta.dirname, "../runtime/app/components/AppSearch.vue")
const searchUtilSource = readFileSync(searchUtilPath, "utf8")
const appSearchSource = readFileSync(appSearchPath, "utf8")

const sampleSections: DocsSearchSection[] = [
  { id: "/docs/kv", title: "KV", titles: ["Docs"], level: 1, content: "Store values by key." },
  { id: "/docs/queue", title: "Queue", titles: ["Docs"], level: 1, content: "Run background jobs." },
]

function createHarness(options: { appBase?: string, dev?: boolean, saveData?: boolean, fetchImpl?: (url: string) => Promise<DocsSearchSection[]> } = {}) {
  const dev = options.dev ?? false
  const appBase = options.appBase ?? "/"
  const fetchMock = vi.fn<(url: string) => Promise<DocsSearchSection[]>>(options.fetchImpl ?? (async () => sampleSections))
  const open = vue.ref(false)
  const online = vue.ref(true)
  const onNuxtReady = vi.fn()
  const shortcuts: Record<string, ShortcutEntry> = {}
  const defineShortcuts = vi.fn((config: Record<string, ShortcutEntry>) => {
    Object.assign(shortcuts, config)
    return () => {}
  })
  const nav = { connection: options.saveData ? { saveData: true } : { saveData: false } }

  const utilCode = transpileModule(searchUtilSource.replaceAll("import.meta.dev", String(dev)), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext },
  }).outputText
  const utilExports: {
    prefetchDocsSearch?: (base: string) => void
  } = {}
  runInNewContext(utilCode, {
    exports: utilExports,
    $fetch: fetchMock,
    navigator: nav,
    require: (id: string) => {
      if (id === "#docs/navigation") return navigation
      throw new Error(`Unexpected docs-search import: ${id}`)
    },
  })

  const compiled = compileScript(parse(appSearchSource, { filename: appSearchPath }).descriptor, {
    id: appSearchPath,
    inlineTemplate: true,
  }).content
  const componentCode = transpileModule(compiled.replaceAll("import.meta.dev", String(dev)), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext },
  }).outputText
  const componentExports: { default?: vue.Component } = {}
  runInNewContext(componentCode, {
    ...vue,
    document,
    exports: componentExports,
    useDocsConfig: () => ({ appBase }),
    useDocsManifest: () => ({
      pages: [{ path: "/hidden", sourceTitle: "Hidden", navigation: false }],
      sections: [
        {
          id: "kv",
          title: "KV",
          path: "/docs/kv",
          pages: [{ title: "KV", sourceTitle: "KV", path: "/docs/kv", navigation: true }],
        },
      ],
    }),
    useDocsIcons: () => ({ section: () => "i-lucide-database", page: () => "i-lucide-file" }),
    useContentSearch: () => ({ open }),
    onNuxtReady,
    require: (id: string) => {
      if (id === "vue") return vue
      if (id === "@vite-hub/ui") return { Empty }
      if (id === "@vueuse/core") return { useOnline: () => online }
      if (id === "#imports") return { defineShortcuts }
      if (id === "#docs/navigation") return navigation
      if (id === "../utils/docs-search") return utilExports
      throw new Error(`Unexpected AppSearch import: ${id}`)
    },
  })

  let capturedProps: SearchStubProps | undefined
  const LazyUContentSearch = vue.defineComponent({
    name: "LazyUContentSearch",
    props: {
      searchTerm: { type: String, default: "" },
      input: { type: Object, default: () => ({}) },
      shortcut: { type: String, default: undefined },
      links: { type: Array, default: () => [] },
      navigation: { type: Array, default: () => [] },
      search: { type: Function as vue.PropType<SearchStubProps["search"]>, required: true },
      searchStatus: { type: String, default: "idle" },
      searchDelay: { type: Number, default: 0 },
      fuse: { type: Object, default: () => ({}) },
    },
    emits: ["update:searchTerm"],
    setup(props, { emit, slots }) {
      capturedProps = props
      const results = vue.shallowRef<DocsSearchSection[]>([])
      vue.watch([() => props.searchTerm, () => props.searchStatus === "ready"], async ([term]) => {
        results.value = term ? await props.search(term) : []
      })
      return () => vue.h("div", { "data-test": "content-search", "data-status": props.searchStatus, "data-shortcut": props.shortcut }, [
        vue.h("input", {
          ...props.input,
          value: props.searchTerm,
          onInput: (event: Event) => emit("update:searchTerm", (event.target as HTMLInputElement).value),
        }),
        slots.close?.(),
        results.value.length ? results.value.map(result => {
          const item = { label: result.title, prefix: result.titles.join(" > ") + " >", description: result.content }
          return vue.h("a", { href: result.id }, [
            slots["item-label"]?.({ item }),
            vue.h("span", slots["item-description"]?.({ item })),
          ])
        }) : slots.empty?.({ searchTerm: props.searchTerm }),
        slots.footer?.(),
      ])
    },
  })

  const wrapper = mount(componentExports.default!, {
    attachTo: document.body,
    global: {
      components: {
        LazyUContentSearch,
        UButton: vue.defineComponent({ setup: (_, { slots }) => () => vue.h("button", slots.default?.()) }),
      },
      stubs: { UIcon: true, UKbd: true },
    },
  })

  return {
    wrapper,
    open,
    online,
    fetchMock,
    onNuxtReady,
    defineShortcuts,
    shortcuts,
    prefetchDocsSearch: utilExports.prefetchDocsSearch!,
    getCapturedProps: () => capturedProps,
  }
}

describe("AppSearch lazy loading and shortcut", () => {
  it("does not fetch the search index or mount LazyUContentSearch on cold page load", async () => {
    const harness = createHarness()
    try {
      await flushPromises()
      expect(harness.onNuxtReady).not.toHaveBeenCalled()
      expect(harness.fetchMock).not.toHaveBeenCalled()
      expect(harness.wrapper.find('[data-test="content-search"]').exists()).toBe(false)
    }
    finally {
      harness.wrapper.unmount()
    }
  })

  it("registers meta_k before mounting, disables duplicate modal shortcut, and loads search on first trigger", async () => {
    const harness = createHarness()
    try {
      expect(harness.defineShortcuts).toHaveBeenCalledOnce()
      expect(harness.shortcuts.meta_k?.usingInput).toBe(true)

      harness.shortcuts.meta_k!.handler()
      await flushPromises()

      expect(harness.open.value).toBe(true)
      expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/api/_docs/search.json")
      const modal = harness.wrapper.find('[data-test="content-search"]')
      expect(modal.exists()).toBe(true)
      expect(modal.attributes("data-shortcut")).toBe("")
      expect(modal.attributes("data-status")).toBe("ready")
      const results = await harness.getCapturedProps()!.search("kv", { limit: 10 })
      expect(results[0]?.id).toBe("/docs/kv")

      harness.shortcuts.meta_k!.handler()
      await flushPromises()
      expect(harness.open.value).toBe(false)
      expect(harness.fetchMock).toHaveBeenCalledOnce()
    }
    finally {
      harness.wrapper.unmount()
    }
  })

  it("mounts and loads under the configured appBase when open becomes true", async () => {
    const harness = createHarness({ appBase: "/portal/" })
    try {
      harness.open.value = true
      await flushPromises()

      expect(harness.wrapper.find('[data-test="content-search"]').exists()).toBe(true)
      expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/portal/api/_docs/search.json")
      expect(harness.getCapturedProps()?.searchStatus).toBe("ready")
    }
    finally {
      harness.wrapper.unmount()
    }
  })

  it("finds visible pages while the index loads, then searches the full text", async () => {
    const index = Promise.withResolvers<DocsSearchSection[]>()
    const harness = createHarness({ dev: true, fetchImpl: () => index.promise })
    try {
      harness.open.value = true
      await flushPromises()
      const input = harness.wrapper.get("input")
      await input.setValue("kv")
      await flushPromises()
      expect(harness.wrapper.get("a").attributes("href")).toBe("/docs/kv")
      await input.setValue("Hidden")
      await flushPromises()
      expect(harness.wrapper.find("a").exists()).toBe(false)
      await input.setValue("background jobs")
      index.resolve(sampleSections)
      await flushPromises()
      expect(harness.wrapper.get("a").attributes("href")).toBe("/docs/queue")
    }
    finally {
      harness.wrapper.unmount()
    }
  })

  it("deduplicates hover or focus prefetch with opening the dialog", async () => {
    const harness = createHarness()
    try {
      harness.prefetchDocsSearch("/")
      harness.prefetchDocsSearch("/")
      expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/api/_docs/search.json")
      expect(harness.wrapper.find('[data-test="content-search"]').exists()).toBe(false)

      harness.open.value = true
      await flushPromises()

      expect(harness.fetchMock).toHaveBeenCalledOnce()
      expect(harness.wrapper.find('[data-test="content-search"]').exists()).toBe(true)
      expect(harness.getCapturedProps()?.searchStatus).toBe("ready")
    }
    finally {
      harness.wrapper.unmount()
    }
  })

  it("skips prefetch when Save-Data is enabled or in dev, and still loads when opened", async () => {
    for (const options of [{ saveData: true }, { dev: true }]) {
      const harness = createHarness(options)
      try {
        harness.prefetchDocsSearch("/")
        await flushPromises()
        expect(harness.fetchMock).not.toHaveBeenCalled()

        harness.open.value = true
        await flushPromises()
        expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/api/_docs/search.json")
        expect(harness.getCapturedProps()?.searchStatus).toBe("ready")
      }
      finally {
        harness.wrapper.unmount()
      }
    }
  })

  it("retries after a failed prefetch when the reader opens search", async () => {
    let attempts = 0
    const harness = createHarness({
      fetchImpl: async () => {
        attempts += 1
        if (attempts === 1) throw new Error("network error")
        return sampleSections
      },
    })
    try {
      harness.prefetchDocsSearch("/")
      await flushPromises()
      expect(harness.fetchMock).toHaveBeenCalledTimes(1)

      harness.open.value = true
      await flushPromises()
      expect(harness.fetchMock).toHaveBeenCalledTimes(2)
      expect(harness.getCapturedProps()?.searchStatus).toBe("ready")
    }
    finally {
      harness.wrapper.unmount()
    }
  })

  it("shows the latest query's match in an unopened panel when the index arrives", async () => {
    const index = Promise.withResolvers<DocsSearchSection[]>()
    const { wrapper, open, fetchMock, getCapturedProps } = createHarness({ fetchImpl: () => index.promise })
    try {
      open.value = true
      await vue.nextTick()
      const input = wrapper.get("input")
      await input.setValue("queue")
      await input.setValue("KV_INVALID_CURSOR")
      await flushPromises()
      expect(wrapper.text()).toContain("Loading")
      const path = "/docs/kv/diagnostics/kv_invalid_cursor"
      index.resolve([...sampleSections, { id: path, title: "KV_INVALID_CURSOR", titles: ["KV"], level: 2, content: "", panel: true }])
      await flushPromises()
      expect(wrapper.get("a").attributes("href")).toBe(path)
      expect(getCapturedProps()?.navigation).toContainEqual(expect.objectContaining({ path, title: "KV" }))
      expect(fetchMock).toHaveBeenCalledOnce()
    }
    finally {
      wrapper.unmount()
    }
  })

  it("leads with the title, keeps long queries in the input and offers a named close control", async () => {
    const { wrapper, open } = createHarness()
    try {
      open.value = true
      await flushPromises()
      const input = wrapper.get('input[aria-label="Search docs"]')
      await input.setValue("queue")
      await flushPromises()
      expect(wrapper.get("a").findAll("span").map(span => span.text())).toEqual(["Queue", "Docs"])
      const query = "missing".repeat(50)
      await input.setValue(query)
      await flushPromises()
      expect(wrapper.get('[role="status"]').text()).toContain("Try a shorter name")
      expect(wrapper.text()).not.toContain(query)
      await wrapper.get('button[aria-label="Close search"]').trigger("click")
      expect(open.value).toBe(false)
    }
    finally {
      wrapper.unmount()
    }
  })

  it("retries in place and returns focus to the same query", async () => {
    const { wrapper, open, fetchMock } = createHarness()
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    try {
      open.value = true
      await vue.nextTick()
      const input = wrapper.get("input")
      await input.setValue("kv")
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain("Showing page matches only")
      expect(wrapper.get("a").attributes("href")).toBe("/docs/kv")
      const retry = wrapper.get<HTMLButtonElement>('[data-slot="empty-content"] button')
      expect(retry.text()).toBe("Retry search")
      retry.element.focus()
      await retry.trigger("click")
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(open.value).toBe(true)
      expect(document.activeElement).toBe(input.element)
      expect(input.element.value).toBe("kv")
      expect(wrapper.get("a").attributes("href")).toBe("/docs/kv")
      expect(wrapper.text()).not.toContain("Retry search")
    }
    finally {
      wrapper.unmount()
    }
  })

  it("retries the current query on reconnect only while open", async () => {
    const { wrapper, open, online, fetchMock } = createHarness()
    fetchMock.mockRejectedValueOnce(new Error("network"))
    try {
      online.value = false
      open.value = true
      await flushPromises()
      const input = wrapper.get("input")
      await input.setValue("queue")
      expect(wrapper.get('[role="alert"]').text()).toContain("offline")
      online.value = true
      await flushPromises()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(input.element.value).toBe("queue")
      expect(wrapper.get("a").attributes("href")).toBe("/docs/queue")
    }
    finally {
      wrapper.unmount()
    }
  })
})
