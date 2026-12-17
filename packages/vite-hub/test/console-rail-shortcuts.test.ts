// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"
import { nextTick, reactive } from "vue"

const mocks = vi.hoisted(() => ({ push: vi.fn(), closeDrawer: vi.fn() }))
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

import Dialog from "../src/console/runtime/components/console-dialog.vue"

function press(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true, ...init })
  target.dispatchEvent(event)
  return event
}

function add(html: string): HTMLElement {
  document.body.insertAdjacentHTML("beforeend", html)
  return document.body.lastElementChild as HTMLElement
}

async function mountRail() {
  const wrapper = mount({ ...Rail, render: () => null }, { props: { sectionsBase: "/sections" } })
  await expect.poll(() => {
    press("g")
    press("k")
    return mocks.push.mock.calls.length
  }).toBeGreaterThan(0)
  mocks.push.mockClear()
  return wrapper
}

afterEach(() => {
  document.body.innerHTML = ""
  vi.clearAllMocks()
})

describe("Console Go to chord", () => {
  it("opens the section of the second key and closes the drawer on each route change", async () => {
    const wrapper = await mountRail()
    try {
      mocks.closeDrawer.mockClear()
      route.fullPath = "/auth"
      await nextTick()
      route.fullPath = "/"
      await nextTick()
      expect(mocks.closeDrawer).toHaveBeenCalledTimes(2)

      press("g")
      expect(press("a").defaultPrevented).toBe(true)
      expect(mocks.push).toHaveBeenLastCalledWith({ name: "vitehub-console-agents" })
      press("g")
      press("g", document.body, { repeat: true })
      press("o")
      expect(mocks.push).toHaveBeenLastCalledWith({ name: "vitehub-console" })
      press("o")
      expect(mocks.push).toHaveBeenCalledTimes(2)
    }
    finally { wrapper.unmount() }
  })

  it("stops after another key, a focus change, or the delay", async () => {
    const wrapper = await mountRail()
    try {
      press("g")
      press("z")
      press("o")
      press("g")
      add("<button>Other</button>").focus()
      press("o")
      press("g")
      await new Promise(resolve => setTimeout(resolve, 850))
      press("o")
      expect(mocks.push).not.toHaveBeenCalled()
    }
    finally { wrapper.unmount() }
  })

  it.each(["<input>", "<textarea></textarea>", "<select></select>", "<div contenteditable='true' tabindex='0'></div>"])("ignores chords that start in or cross %s", async (html) => {
    const wrapper = await mountRail()
    try {
      const editor = add(html)
      press("g", editor)
      press("a")
      press("g")
      expect(press("o", editor).defaultPrevented).toBe(false)
      press("g", editor)
      press("a", editor)
      expect(mocks.push).not.toHaveBeenCalled()
    }
    finally { wrapper.unmount() }
  })

  it("does not navigate behind a modal dialog", async () => {
    const wrapper = await mountRail()
    const dialog = mount(Dialog, { props: { open: true, title: "Edit" }, attachTo: document.body })
    try {
      await expect.poll(() => document.querySelector("[role=dialog]")).not.toBeNull()
      const content = document.querySelector("[role=dialog]")!
      press("g", content)
      press("a", content)
      expect(mocks.push).not.toHaveBeenCalled()
    }
    finally {
      dialog.unmount()
      wrapper.unmount()
    }
  })
})

it("toggles the sidebar in the shared shell for app and team pages", () => {
  setConsoleSidebarOpen(false)
  const wrapper = mount({ ...Sidebar, render: () => null }, { props: { homeHref: "/", homeLabel: "Apps", search: false } })
  try {
    press("[")
    expect(consoleSidebarOpen.value).toBe(true)
    press("[")
    expect(consoleSidebarOpen.value).toBe(false)
  }
  finally { wrapper.unmount(); setConsoleSidebarOpen(false) }
})
