// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest"

import start from "../src/page/console.ts"

import type { ViteHubPageToolContext } from "@vite-hub/internal/runtime/page-tools-loader"

vi.mock("../src/page/console-link.ts", () => ({
  consoleScriptSource: () => ({ base: "/portal", consoleOrigin: "https://console.vitehub.dev" }),
  consolePageLink: (origin: string, base: string, fields: string[]) => `https://console.vitehub.dev/open?app=${origin}${base}&fields=${fields.join(",")}`,
  consoleEditorEmbedLink: (origin: string, base: string, fields: string[]) => fields.length ? `https://console.vitehub.dev/open?app=${origin}${base}&fields=${fields.join(",")}&embed=editor` : undefined,
}))

const aborts: AbortController[] = []

function pageWindowStub() {
  return { body: document.createElement("div"), show: vi.fn(), hide: vi.fn(), destroy: vi.fn(), syncColorScheme: vi.fn() }
}

function context(menu?: ViteHubPageToolContext["menu"], more: Partial<ViteHubPageToolContext> = {}) {
  const bar = document.createElement("vitehub-tool")
  document.body.append(bar)
  const onOpen = vi.fn<ViteHubPageToolContext["onOpen"]>()
  const tool = { id: "console", label: "Console", icon: "", script: "/page-tool.js" }
  const abort = new AbortController()
  aborts.push(abort)
  const whatTheToolReads: Partial<ViteHubPageToolContext> = { bar, tool, onOpen, signal: abort.signal, createWindow: pageWindowStub, ...(menu ? { menu } : {}), ...more }
  void start(whatTheToolReads as ViteHubPageToolContext)
  return { bar, onOpen }
}

function userActivation(isActive: boolean) {
  Object.defineProperty(navigator, "userActivation", { value: { isActive }, configurable: true })
}

afterEach(() => {
  for (const abort of aborts.splice(0)) abort.abort()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

it("adds Open in the Console to the pill's menu and draws nothing in the bar", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null)
  document.body.insertAdjacentHTML("beforeend", '<h1 data-content-field="settings#title">Title</h1>')
  const menu = vi.fn<ViteHubPageToolContext["menu"]>()
  const { bar, onOpen } = context(menu)
  expect(bar.shadowRoot).toBeNull()
  expect(bar.hasChildNodes()).toBe(false)
  const item = menu.mock.lastCall![0].find(entry => entry.id === "console")
  expect([item!.id, item!.label, item!.icon]).toEqual(["console", "Open in the Console", "M7 7h10v10M7 17 17 7"])
  item!.press()
  expect(open).toHaveBeenLastCalledWith(`https://console.vitehub.dev/open?app=${location.origin}/portal&fields=settings#title`, "_blank", "noopener")
  onOpen.mock.lastCall![0]()
  expect(open).toHaveBeenCalledTimes(2)
})

it("draws its button in the bar of an app whose loader has no menu", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null)
  const { bar } = context()
  const button = bar.shadowRoot!.querySelector("button")!
  expect(button.textContent).toBe("Console")
  button.click()
  expect(open).toHaveBeenCalledOnce()
})

function editor() {
  document.body.insertAdjacentHTML("beforeend", '<h1 data-content-field="settings#title">Title</h1>')
  const pageWindow = pageWindowStub()
  const { body } = pageWindow
  const createWindow = vi.fn<ViteHubPageToolContext["createWindow"]>(() => pageWindow)
  const menu = vi.fn<ViteHubPageToolContext["menu"]>()
  const abort = new AbortController()
  aborts.push(abort)
  context(menu, { createWindow, signal: abort.signal, open: false })
  const edit = menu.mock.lastCall![0].find(item => item.id === "console-edit")!
  return { abort, body, createWindow, edit, menu, pageWindow }
}

function say(source: MessageEventSource | null, origin: string, event: string) {
  window.dispatchEvent(new MessageEvent("message", { data: { source: "vitehub-console-embed", event }, origin, source }))
}

it("adds Edit this page next to Open in the Console only when the page shows a document", () => {
  const { edit, menu } = editor()
  expect([edit.label, ...menu.mock.lastCall![0].map(item => item.label)]).toEqual(["Edit this page", "Edit this page", "Open in the Console"])
  document.body.replaceChildren()
  const plain = vi.fn<ViteHubPageToolContext["menu"]>()
  context(plain)
  expect(plain.mock.lastCall![0].map(item => item.id)).toEqual(["console"])
})

it("opens the editor embed in a page window whose header links to the full Console page", () => {
  const { body, createWindow, edit, pageWindow } = editor()
  edit.press()
  const options = createWindow.mock.lastCall![0]
  expect(options.title).toBe("Edit this page")
  expect(options.href!()).toBe(`https://console.vitehub.dev/open?app=${location.origin}/portal&fields=settings#title`)
  const frame = body.querySelector("iframe")!
  expect(frame.getAttribute("src")).toBe(`https://console.vitehub.dev/open?app=${location.origin}/portal&fields=settings#title&embed=editor`)
  expect(pageWindow.show).toHaveBeenCalledOnce()
  expect(document.documentElement.hasAttribute("data-vitehub-editing")).toBe(true)
  options.onHide!()
  expect(document.documentElement.hasAttribute("data-vitehub-editing")).toBe(false)
})

it("opens the Console in a new tab when the frame says it is unavailable, and ignores other senders", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null)
  userActivation(true)
  const { body, edit, pageWindow } = editor()
  edit.press()
  const frame = body.querySelector("iframe")!
  say(frame.contentWindow, "https://evil.example.com", "unavailable")
  say(window, "https://console.vitehub.dev", "unavailable")
  expect(open).not.toHaveBeenCalled()
  say(frame.contentWindow, "https://console.vitehub.dev", "unavailable")
  expect(pageWindow.hide).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledWith(`https://console.vitehub.dev/open?app=${location.origin}/portal&fields=settings#title`, "_blank", "noopener")
  expect(body.querySelector("iframe")).toBeNull()
})

it("opens no tab when the frame answers after the person closed the window", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null)
  userActivation(true)
  const { body, createWindow, edit, pageWindow } = editor()
  edit.press()
  const frame = body.querySelector("iframe")!
  createWindow.mock.lastCall![0].onHide!()
  say(frame.contentWindow, "https://console.vitehub.dev", "unavailable")
  expect(open).not.toHaveBeenCalled()
  expect(pageWindow.hide).not.toHaveBeenCalled()
  expect(body.querySelector("iframe")).toBe(frame)
})

it("keeps the window with a link when the browser would block the new tab", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null)
  userActivation(false)
  const { body, edit } = editor()
  edit.press()
  say(body.querySelector("iframe")!.contentWindow, "https://console.vitehub.dev", "unavailable")
  expect(open).not.toHaveBeenCalled()
  expect(body.querySelector("a")!.getAttribute("href")).toBe(`https://console.vitehub.dev/open?app=${location.origin}/portal&fields=settings#title`)
})

it("gives way to the Console in a new tab when the frame says nothing in time", () => {
  vi.useFakeTimers()
  const open = vi.spyOn(window, "open").mockReturnValue(null)
  userActivation(true)
  try {
    const { body, edit } = editor()
    edit.press()
    vi.advanceTimersByTime(9_999)
    expect(open).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(open).toHaveBeenCalledOnce()
    expect(body.querySelector("iframe")).toBeNull()
  }
  finally {
    vi.useRealTimers()
  }
})

it("asks the Content tool to check the draft when the window closes after a save", () => {
  const check = vi.fn()
  window.addEventListener("vitehub-content-check", check)
  const { body, createWindow, edit } = editor()
  edit.press()
  const frame = body.querySelector("iframe")!
  say(frame.contentWindow, "https://console.vitehub.dev", "ready")
  createWindow.mock.lastCall![0].onHide!()
  expect(check).not.toHaveBeenCalled()
  edit.press()
  say(frame.contentWindow, "https://console.vitehub.dev", "saved")
  createWindow.mock.lastCall![0].onHide!()
  expect(check).toHaveBeenCalledOnce()
  window.removeEventListener("vitehub-content-check", check)
})
