// @vitest-environment happy-dom
import * as command from "@ui-sdk/vue/command"
import * as dialog from "@ui-sdk/vue/dialog"
import * as shortcuts from "@ui-sdk/vue/shortcuts"
import { Button, Empty, Icon } from "@vite-hub/ui"
import { flushPromises, mount } from "@vue/test-utils"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import * as vue from "vue"

import * as navigation from "../src/navigation.ts"
import { compileRuntimeSfc, evalCjs, loadRuntimeModule, NuxtLinkStub } from "./support/vue-vm.ts"

import type { DocsSearchSection } from "../src/types.ts"

const Dialog = vue.defineComponent({
  props: { open: Boolean },
  setup: (props, { slots }) => () => props.open && slots.default?.(),
})

const appSearchByDev = {
  false: compileRuntimeSfc("components/AppSearch.vue", { transform: script => script.replaceAll("import.meta.dev", "false") }),
  true: compileRuntimeSfc("components/AppSearch.vue", { transform: script => script.replaceAll("import.meta.dev", "true") }),
}

const sampleSections: DocsSearchSection[] = [
  { id: "/docs/kv", title: "KV", titles: ["Docs"], level: 1, content: "Store values by key." },
  { id: "/docs/queue", title: "Queue", titles: ["Docs"], level: 1, content: "Run background jobs." },
]

function createHarness(options: { appBase?: string, dev?: boolean, modal?: boolean, saveData?: boolean, fetchImpl?: (url: string) => Promise<DocsSearchSection[]> } = {}) {
  const dev = options.dev ?? false
  const appBase = options.appBase ?? "/"
  const fetchMock = vi.fn<(url: string) => Promise<DocsSearchSection[]>>(options.fetchImpl ?? (async () => sampleSections))
  const open = vue.ref(false)
  const online = vue.ref(true)
  const onNuxtReady = vi.fn()
  const nav = { connection: options.saveData ? { saveData: true } : { saveData: false } }

  const utilExports = loadRuntimeModule<{ prefetchDocsSearch?: (base: string) => void }>(
    "utils/docs-search.ts",
    { "#docs/navigation": navigation },
    { $fetch: fetchMock, navigator: nav },
    source => source.replaceAll("import.meta.dev", String(dev)),
  )

  const component = evalCjs<{ default: vue.Component }>(
    appSearchByDev[dev ? "true" : "false"],
    {
      vue,
      "@vite-hub/ui": { Button, Empty, Icon },
      "@vueuse/core": { useOnline: () => online },
      "@ui-sdk/vue/command": command,
      "@ui-sdk/vue/dialog": options.modal ? dialog : { Dialog, DialogContent: "div", DialogTitle: "h2", DialogBackdrop: "div" },
      "@ui-sdk/vue/shortcuts": shortcuts,
      "#docs/navigation": navigation,
      "../utils/docs-search": utilExports,
    },
    {
      ...vue,
      document,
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
      useDocsSearchOpen: () => open,
      onNuxtReady,
    },
  ).default

  const wrapper = mount(component, {
    attachTo: document.body,
    global: { components: { NuxtLink: NuxtLinkStub } },
  })
  onTestFinished(() => { wrapper.unmount() })

  return {
    wrapper,
    open,
    online,
    fetchMock,
    onNuxtReady,
    prefetchDocsSearch: utilExports.prefetchDocsSearch!,
  }
}

function pressSearchKeys(target: Element) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true, composed: true }))
}

describe("AppSearch lazy loading and shortcut", () => {
  it("does not fetch the search index or mount the dialog on cold page load", async () => {
    const harness = createHarness()
    await flushPromises()
    expect(harness.onNuxtReady).not.toHaveBeenCalled()
    expect(harness.fetchMock).not.toHaveBeenCalled()
    expect(harness.wrapper.find("input").exists()).toBe(false)
  })

  it("opens search with Mod+K, closes it from its modal dialog, and loads the index once", async () => {
    const harness = createHarness({ modal: true })
    pressSearchKeys(document.body)
    await flushPromises()
    expect(harness.open.value).toBe(true)
    expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/api/_docs/search.json")
    await expect.poll(() => document.querySelector("[role=dialog] input")).not.toBeNull()

    pressSearchKeys(document.querySelector("[role=dialog] input")!)
    await flushPromises()
    expect(harness.open.value).toBe(false)

    pressSearchKeys(document.body)
    await flushPromises()
    expect(harness.open.value).toBe(true)
    expect(harness.fetchMock).toHaveBeenCalledOnce()
  })

  it("mounts and loads under the configured appBase when open becomes true", async () => {
    const harness = createHarness({ appBase: "/portal/" })
    harness.open.value = true
    await flushPromises()

    expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/portal/api/_docs/search.json")
    await harness.wrapper.get("input").setValue("kv")
    expect(harness.wrapper.get("a").attributes("href")).toBe("/docs/kv")
    expect(harness.wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it("finds visible pages while the index loads, then searches the full text", async () => {
    const index = Promise.withResolvers<DocsSearchSection[]>()
    const harness = createHarness({ dev: true, fetchImpl: () => index.promise })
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
  })

  it("deduplicates hover or focus prefetch with opening the dialog", async () => {
    const harness = createHarness()
    harness.prefetchDocsSearch("/")
    harness.prefetchDocsSearch("/")
    expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/api/_docs/search.json")
    expect(harness.wrapper.find("input").exists()).toBe(false)

    harness.open.value = true
    await flushPromises()

    expect(harness.fetchMock).toHaveBeenCalledOnce()
    expect(harness.wrapper.find("input").exists()).toBe(true)
    expect(harness.wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it("skips prefetch when Save-Data is enabled or in dev, and still loads when opened", async () => {
    for (const options of [{ saveData: true }, { dev: true }]) {
      const harness = createHarness(options)
      harness.prefetchDocsSearch("/")
      await flushPromises()
      expect(harness.fetchMock).not.toHaveBeenCalled()

      harness.open.value = true
      await flushPromises()
      expect(harness.fetchMock).toHaveBeenCalledExactlyOnceWith("/api/_docs/search.json")
      expect(harness.wrapper.find('[role="status"]').exists()).toBe(false)
      harness.wrapper.unmount()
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
    harness.prefetchDocsSearch("/")
    await flushPromises()
    expect(harness.fetchMock).toHaveBeenCalledTimes(1)

    harness.open.value = true
    await flushPromises()
    expect(harness.fetchMock).toHaveBeenCalledTimes(2)
    expect(harness.wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it("shows the latest query's match in an unopened panel when the index arrives", async () => {
    const index = Promise.withResolvers<DocsSearchSection[]>()
    const { wrapper, open, fetchMock } = createHarness({ fetchImpl: () => index.promise })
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
    expect(wrapper.get("a").text()).toContain("KV_INVALID_CURSORKV")
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("leads with the title, keeps long queries in the input and offers a named close control", async () => {
    const { wrapper, open } = createHarness()
    open.value = true
    await flushPromises()
    const input = wrapper.get('input[aria-label="Search docs"]')
    await input.setValue("queue")
    await flushPromises()
    expect(wrapper.get(".vh-search-title").text()).toBe("Queue")
    expect(wrapper.get("a").text()).toContain("Docs")
    const query = "missing".repeat(50)
    await input.setValue(query)
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toContain("Try a shorter name")
    expect(wrapper.text()).not.toContain(query)
    await wrapper.get('button[aria-label="Close search"]').trigger("click")
    expect(open.value).toBe(false)
  })

  it("retries in place and returns focus to the same query", async () => {
    const { wrapper, open, fetchMock } = createHarness()
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    open.value = true
    await vue.nextTick()
    const input = wrapper.get("input")
    await input.setValue("kv")
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain("Showing page matches only")
    expect(wrapper.get("a").attributes("href")).toBe("/docs/kv")
    const retry = wrapper.get<HTMLButtonElement>('[role="alert"] button')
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
  })

  it("retries the current query on reconnect only while open", async () => {
    const { wrapper, open, online, fetchMock } = createHarness()
    fetchMock.mockRejectedValueOnce(new Error("network"))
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
  })
})
