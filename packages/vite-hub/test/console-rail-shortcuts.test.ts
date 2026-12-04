import { createRenderer, nextTick, reactive, ssrContextKey } from "vue"
import { afterEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ push: vi.fn(), shortcuts: vi.fn(), closeDrawer: vi.fn() }))
vi.mock("@ui-sdk/vue/shortcuts", async importOriginal => ({
  ...await importOriginal<typeof import("@ui-sdk/vue/shortcuts")>(),
  useShortcut: mocks.shortcuts,
}))
vi.mock("../src/console/runtime/client/project-session", () => ({
  useConsoleProjects: () => ({ mode: "embedded" }),
}))
vi.mock("../src/console/runtime/components/console-section-icon.vue", () => ({ default: { render: () => null } }))
const route = reactive({ name: "vitehub-console", params: {}, fullPath: "/" })
vi.mock("../src/console/runtime/client/sidebar", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/sidebar")>(),
  closeConsoleSidebarDrawer: mocks.closeDrawer,
}))
vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ push: mocks.push }),
}))
vi.mock("../src/console/runtime/client/request", () => ({
  requestConsole: async () => ({ sections: ["agents", "kv"], auth: false }),
}))

import Rail from "../src/console/runtime/components/console-rail.vue"
import Sidebar from "../src/console/runtime/components/console-sidebar.vue"
import { consoleSidebarOpen, setConsoleSidebarOpen } from "../src/console/runtime/client/sidebar"

const renderer = createRenderer({
  createComment: () => ({}), createElement: () => ({}), createText: () => ({}),
  insert() {}, nextSibling: () => null, parentNode: () => null,
  patchProp() {}, remove() {}, setElementText() {}, setText() {},
})

class EditingElement {
  constructor(readonly tagName: string, readonly isContentEditable = false) {}
  matches() { return ["INPUT", "TEXTAREA", "SELECT"].includes(this.tagName) }
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

describe("Console Go to chord focus", () => {
  it.each([
    new EditingElement("INPUT"),
    new EditingElement("TEXTAREA"),
    new EditingElement("DIV", true),
    new EditingElement("SPAN", true),
    new EditingElement("SELECT"),
  ])("rejects chords that start in or cross an editor: %o", async (editor) => {
    const target = new EventTarget()
    const document = { activeElement: new EditingElement("BODY") }
    vi.stubGlobal("window", target)
    vi.stubGlobal("document", document)
    vi.stubGlobal("HTMLElement", EditingElement)
    const app = renderer.createApp({ ...Rail, render: () => null }, { sectionsBase: "/sections" })
    app.provide(ssrContextKey, {})
    app.mount({})
    await nextTick()
    await nextTick()
    mocks.closeDrawer.mockClear()
    route.fullPath = "/auth"
    await nextTick()
    route.fullPath = "/"
    await nextTick()
    expect(mocks.closeDrawer).toHaveBeenCalledTimes(2)
    let now = 1_000
    function key(key: string, after = 10, origin = document.activeElement) {
      now += after
      const event = Object.assign(new Event("keydown", { cancelable: true }), { key, composedPath: () => [origin, document.activeElement, target] })
      Object.defineProperty(event, "timeStamp", { value: now })
      target.dispatchEvent(event)
      return event
    }
    function focus(element: EditingElement) {
      document.activeElement = element
      target.dispatchEvent(new Event("focusin"))
    }
    const body = document.activeElement
    try {
      focus(editor)
      key("g")
      focus(body)
      key("a")
      expect(mocks.push).not.toHaveBeenCalled()

      focus(body)
      key("g", 10, editor)
      expect(key("o", 10, editor).defaultPrevented).toBe(false)
      key("g")
      expect(key("o", 10, editor).defaultPrevented).toBe(false)
      expect(mocks.push).not.toHaveBeenCalled()

      key("g")
      focus(editor)
      focus(body)
      key("a")
      expect(mocks.push).not.toHaveBeenCalled()

      focus(editor)
      key("g")
      key("a")
      expect(mocks.push).not.toHaveBeenCalled()

      focus(body)
      key("g")
      key("a", 801)
      expect(mocks.push).not.toHaveBeenCalled()

      key("g")
      key("a")
      expect(mocks.push).toHaveBeenCalledExactlyOnceWith({ name: "vitehub-console-agents" })
      key("g")
      key("o")
      expect(mocks.push).toHaveBeenLastCalledWith({ name: "vitehub-console" })
      key("g")
      key("k")
      expect(mocks.push).toHaveBeenLastCalledWith({ name: "vitehub-console-kv" })
      key("g")
      key("z")
      key("o")
      expect(mocks.push).toHaveBeenCalledTimes(3)
    }
    finally { app.unmount() }
  })
})

it("registers the sidebar toggle in the shared shell for app and team pages", () => {
  vi.stubGlobal("document", new EventTarget())
  vi.stubGlobal("requestAnimationFrame", vi.fn())
  setConsoleSidebarOpen(false)
  const app = renderer.createApp({ ...Sidebar, render: () => null }, { homeHref: "/", homeLabel: "Apps", search: false })
  app.provide(ssrContextKey, {})
  app.mount({})
  try {
    expect(mocks.shortcuts).toHaveBeenCalledTimes(1)
    const [keys, toggle] = mocks.shortcuts.mock.calls[0]! as [string, () => void]
    expect(keys).toBe("[")
    toggle()
    expect(consoleSidebarOpen.value).toBe(true)
    toggle()
    expect(consoleSidebarOpen.value).toBe(false)
  }
  finally { app.unmount(); setConsoleSidebarOpen(false) }
})
