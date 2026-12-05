// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import start from "../src/page/content.ts"

import type { ViteHubPageToolContext } from "@vite-hub/internal/runtime/page-tools-loader"

vi.mock("../src/page/console-link.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../src/page/console-link.ts")>(),
  consoleScriptSource: () => ({ base: "", consoleOrigin: "https://console.example.com" }),
}))

const page = "https://app.example.com/blog/hello"
const draftUrl = "https://console.example.com/open?project=https%3A%2F%2Fapp.example.com&path=%2Fcontent%2Fposts%2Fhello%3Fdraft"
const consoleMethods = ["debug", "error", "info", "log", "warn"] as const

function open(search: string) {
  const assign = vi.fn()
  vi.stubGlobal("location", { href: `${page}${search}`, origin: "https://app.example.com", pathname: "/blog/hello", search, assign })
  return assign
}

function context(given: Partial<ViteHubPageToolContext> = {}) {
  const bar = document.createElement("vitehub-tool")
  document.body.append(bar)
  const notice = vi.fn()
  const value: ViteHubPageToolContext = {
    tool: { id: "content", label: "Content", icon: "i-lucide-file-pen-line", script: "/content-tool.js" },
    bar,
    signal: new AbortController().signal,
    open: false,
    linked: false,
    createWindow: () => { throw new Error("The Content tool opens no window.") },
    createTab: () => { throw new Error("The Content tool draws no tab.") },
    notice,
    openTool: async () => false,
    menu: () => {},
    onOpen: () => {},
    beforeExit: () => {},
    exit: () => {},
    ...given,
  }
  return { bar, notice, value }
}

function views(bar: HTMLElement) {
  const group = bar.shadowRoot!.querySelector("[role=group]")!
  const buttons = [...group.querySelectorAll("button")]
  return {
    label: group.getAttribute("aria-label"),
    buttons,
    state: buttons.map(button => [button.textContent, button.getAttribute("aria-pressed"), button.hasAttribute("data-chosen"), button.querySelector("i") !== null]),
  }
}

beforeEach(() => {
  document.body.innerHTML = `<h1 data-content-field="posts:hello#title">Hello</h1>`
  sessionStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the Draft and Published switch of the Content tool", () => {
  it("draws one switch in the bar, with Draft chosen, its dot, and the notice in the draft view", () => {
    open("?vitehub-content-preview=")
    const { bar, notice, value } = context()
    start(value)
    expect(views(bar).label).toBe("Content view")
    expect(views(bar).state).toEqual([["Draft", "true", true, true], ["Published", "false", false, false]])
    expect(notice.mock.calls).toEqual([["This page shows a draft"]])
  })

  it("has no dot and no notice in the published view", () => {
    open("?vitehub-content-published=")
    const { bar, notice, value } = context()
    start(value)
    expect(views(bar).state).toEqual([["Draft", "false", false, false], ["Published", "true", true, false]])
    expect(notice).not.toHaveBeenCalled()
  })

  it("draws the switch with a loader that has no notice", () => {
    open("?vitehub-content-preview=")
    const { bar, value } = context()
    const { notice: _notice, ...older } = value
    start(older as ViteHubPageToolContext)
    expect(views(bar).state).toEqual([["Draft", "true", true, true], ["Published", "false", false, false]])
  })

  it("opens the other view on a press, keeps the view on a press of the chosen one, and prints nothing", () => {
    const printed = consoleMethods.map(method => vi.spyOn(console, method).mockImplementation(() => {}))
    const toPublished = open("?vitehub-content-preview=")
    const first = context()
    start(first.value)
    const [draft, published] = views(first.bar).buttons
    draft!.click()
    expect(toPublished).not.toHaveBeenCalled()
    published!.click()
    expect(toPublished.mock.calls).toEqual([[`${page}?vitehub-content-published=&vitehub=content`]])

    const toDraft = open("?vitehub-content-published=")
    const second = context()
    start(second.value)
    views(second.bar).buttons[0]!.click()
    expect(toDraft.mock.calls).toEqual([[draftUrl]])
    for (const print of printed) expect(print).not.toHaveBeenCalled()
  })

  it("draws nothing on a page that shows no single document", () => {
    document.body.innerHTML = ""
    open("?vitehub-content-preview=")
    const { bar, notice, value } = context()
    start(value)
    expect(bar.shadowRoot).toBeNull()
    expect(notice).not.toHaveBeenCalled()
  })
})
