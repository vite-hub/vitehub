import { createRenderer, nextTick, ssrContextKey } from "vue"
import { createMemoryHistory, createRouter } from "vue-router"
import { describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/console/runtime/client/request", () => ({ requestConsole: mocks.request, loadConsoleKVPages: async () => ({ pages: [], truncated: false }) }))
vi.mock("vite-hub/source/client", async () => {
  const { ref } = await import("vue")
  return { useCollection: () => ({ pending: ref(false), items: ref([]), error: ref(), refresh: vi.fn() }) }
})

import Search from "../src/console/runtime/components/console-search-palette.vue"

const renderer = createRenderer({
  createComment: () => ({}), createElement: () => ({}), createText: () => ({}),
  insert() {}, nextSibling: () => null, parentNode: () => null,
  patchProp() {}, remove() {}, setElementText() {}, setText() {},
})

interface SearchState {
  open: boolean
  searchTerm: string
  paletteError?: { error: unknown }
  retrySearch: () => void
  definitionSearchItems: Array<{ label: string, onSelect: () => Promise<void> }>
}

describe("Console definition search navigation", () => {
  it.each(["", "___en"])("targets the selected database and retains other definition routes with suffix %s", async (suffix) => {
    const sectionsBase = `/sections${suffix}`
    const kvProblem = new Error("KV unavailable")
    let kvAttempts = 0
    mocks.request.mockReset().mockImplementation(async (url, options) => {
      if (url === "/kv") {
        if (++kvAttempts === 1) throw kvProblem
        return { keys: [] }
      }
      return url === sectionsBase
      ? {
          sections: ["databases", "queues", "kv"],
          contributions: [{ id: "queues", label: "Queues", description: "Inspect queues", icon: "queue", view: { kind: "definition-catalog", notice: "" } }],
        }
      : { definitions: [{ name: options.query.section === "databases" ? "analytics" : "emails", file: "definition.ts", source: "project" }] }
    })
    const problem = Object.assign(new Error("Service unavailable"), { code: "CONSOLE_UNAVAILABLE" })
    mocks.request.mockRejectedValueOnce(problem)
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { name: `vitehub-console-databases${suffix}`, path: "/databases/:database?/:table?", component: {} },
      { name: `vitehub-console-queues${suffix}`, path: "/queues", component: {} },
    ] })
    await router.push("/databases/default/users")
    const app = renderer.createApp({ ...Search, render: () => null }, {
      agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase,
    })
    app.use(router)
    app.provide(ssrContextKey, {})
    try {
      const instance = app.mount({})
      const state = (instance.$ as unknown as { setupState: SearchState }).setupState
      await nextTick()
      state.open = true
      state.searchTerm = "analytics"
      await vi.waitFor(() => expect(state.paletteError?.error).toBe(problem))
      state.retrySearch()
      await vi.waitFor(() => expect(state.paletteError?.error).toBe(kvProblem))
      expect(state.definitionSearchItems).toHaveLength(2)
      mocks.request.mockClear()
      state.retrySearch()
      expect(state.definitionSearchItems).toHaveLength(2)
      await vi.waitFor(() => expect(state.paletteError).toBeUndefined())
      expect(kvAttempts).toBe(2)
      expect(mocks.request.mock.calls.map(([url]) => url)).toEqual(["/kv"])
      expect(state.searchTerm).toBe("analytics")
      await state.definitionSearchItems.find(item => item.label === "analytics")!.onSelect()
      expect(router.currentRoute.value.name).toBe(`vitehub-console-databases${suffix}`)
      expect(router.currentRoute.value.params).toEqual({ database: "analytics" })
      expect(router.currentRoute.value.query).toEqual({})

      await state.definitionSearchItems.find(item => item.label === "emails")!.onSelect()
      expect(router.currentRoute.value.name).toBe(`vitehub-console-queues${suffix}`)
      expect(router.currentRoute.value.query).toEqual({ definition: "emails" })
    }
    finally {
      app.unmount()
    }
  })
})
