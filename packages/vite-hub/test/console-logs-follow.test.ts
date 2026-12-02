import { createRenderer, ref, ssrContextKey } from "vue"
import { expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/console/runtime/client/request", () => ({ requestConsole: mocks.request }))
vi.mock("@vueuse/core", async importOriginal => ({ ...await importOriginal<typeof import("@vueuse/core")>(), useMediaQuery: () => ref(true) }))

import Logs from "../src/console/runtime/components/console-logs.vue"
import type { LogEntry } from "../src/logs/source"

const renderer = createRenderer({
  createComment: () => ({}), createElement: () => ({}), createText: () => ({}),
  insert() {}, nextSibling: () => null, parentNode: () => null,
  patchProp() {}, remove() {}, setElementText() {}, setText() {},
})

const event = (id: string): LogEntry => ({ data: { request: id }, id, level: "info", message: `Event ${id}`, service: "api", timestamp: "2026-11-15T12:00:00.000Z" })
const page = (...ids: string[]) => ({
  page: { entries: ids.map(event) },
  source: { filters: [], id: "memory", label: "Memory", retention: { kind: "memory", maxEntries: 1000, maxEntryBytes: 4096 } },
})

it("keeps an open event in the phone drawer when a poll pushes it out of the list", async () => {
  mocks.request.mockResolvedValueOnce(page("e3", "e2", "e1")).mockResolvedValueOnce(page("e5", "e4", "e3"))
  const app = renderer.createApp({ ...Logs, render: () => null }, { logsBase: "/logs", sectionsBase: "/sections" })
  app.provide(ssrContextKey, {})
  try {
    const instance = app.mount({})
    // SAFETY: These are the component setup bindings exposed by Vue's test renderer.
    const state = (instance.$ as unknown as { setupState: { detailOpen: boolean, entries: LogEntry[], load: () => Promise<void>, selected?: LogEntry, selectedId?: string, structuredData: string } }).setupState
    await vi.waitFor(() => expect(state.entries.map(entry => entry.id)).toEqual(["e3", "e2", "e1"]))
    state.selectedId = "e1"
    expect(state.detailOpen).toBe(true)

    await state.load()

    expect(state.entries.map(entry => entry.id)).toEqual(["e5", "e4", "e3"])
    expect(state.detailOpen).toBe(true)
    expect(state.selected?.id).toBe("e1")
    expect(JSON.parse(state.structuredData)).toEqual({ request: "e1" })

    state.detailOpen = false
    expect(state.selected?.id).toBe("e5")
  }
  finally {
    app.unmount()
  }
})
