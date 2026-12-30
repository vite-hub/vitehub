import Fuse from "fuse.js"
import { nextTick } from "vue"
import { describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/console/runtime/client/request", () => ({ requestConsole: mocks.request, loadConsoleKVPages: async () => ({ pages: [], truncated: false }) }))
vi.mock("vite-hub/source/client", async () => {
  const { ref } = await import("vue")
  return { useCollection: () => ({ pending: ref(false), items: ref([]), error: ref(), refresh: vi.fn() }) }
})

import Search from "../src/console/runtime/components/console-search-palette.vue"
import { memoryRouter, mountHeadless } from "./support/console-harness.ts"

interface SearchState {
  open: boolean
  navigationLoading: boolean
  searchTerm: string
  paletteError?: { error: unknown }
  retrySearch: () => void
  definitionSearchItems: Array<{ label: string, onSelect: () => Promise<void> }>
}

describe("Console definition search navigation", () => {
  it("reuses the installed palette index across both debounce timers until commands change", async () => {
    mocks.request.mockReset().mockResolvedValue({ sections: ["queues"], contributions: [] })
    const router = await memoryRouter([{ name: "vitehub-console", path: "/", component: {} }], "/")
    const { state } = mountHeadless<SearchState & {
      debouncedSearchTerm: string
      documentSections: Array<{ details: { id: string }, collections: never[] }>
      documentResults: Array<{ title: string, id: string, collection: { label: string } }>
      shownGroups: Array<{ id: string }>
      kvItems: Array<{ key: string, store: string }>
    }>(Search, {
      agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/sections-index",
    }, { plugins: [router] })
    state.open = true
    await vi.waitFor(() => expect(state.navigationLoading).toBe(false))
    state.documentSections = [{ details: { id: "content" }, collections: [] }]
    const builds = vi.spyOn(Fuse.prototype, "setCollection")
    vi.useFakeTimers()
    try {
      for (const term of ["ca", "cat"]) {
        state.searchTerm = term
        await nextTick()
        await vi.advanceTimersByTimeAsync(100)
        expect(builds).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(50)
        expect(state.debouncedSearchTerm).toBe(term)
        state.documentResults = [{ title: term, id: term, collection: { label: "Posts" } }]
        expect(state.shownGroups).toContainEqual(expect.objectContaining({ id: "documents", items: [expect.objectContaining({ label: term })] }))
        expect(builds).toHaveBeenCalledTimes(1)
      }
      state.kvItems = [{ key: "cat", store: "default" }]
      expect(state.shownGroups.some(group => group.id === "kv")).toBe(true)
      expect(builds).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
      builds.mockRestore()
    }
  })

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
    const router = await memoryRouter([
      { name: `vitehub-console-databases${suffix}`, path: "/databases/:database?/:table?", component: {} },
      { name: `vitehub-console-queues${suffix}`, path: "/queues", component: {} },
    ], "/databases/default/users")
    const { state } = mountHeadless<SearchState>(Search, {
      agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase,
    }, { plugins: [router] })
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
    await vi.waitFor(() => {
      expect(state.navigationLoading).toBe(false)
      expect(state.paletteError).toBeUndefined()
    })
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

    mocks.request.mockClear()
    state.open = false
    await nextTick()
    state.open = true
    await nextTick()
    expect(state.definitionSearchItems).toHaveLength(2)
    expect(mocks.request).not.toHaveBeenCalled()
  })
})
