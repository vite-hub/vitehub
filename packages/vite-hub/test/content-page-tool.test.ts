import { Window } from "happy-dom"
import { afterEach, expect, it, vi } from "vitest"

import start from "../src/page/content.ts"

import type { ViteHubPageToolContext } from "@vite-hub/internal/runtime/page-tools-loader"

function page(search = "") {
  const window = new Window({ url: `https://example.com/blog/hello${search}` })
  vi.stubGlobal("document", window.document)
  vi.stubGlobal("location", window.location)
  return window.document
}

function run(linked: boolean) {
  const tab = document.createElement("vitehub-tab")
  const createTab = vi.fn(() => tab)
  const script = "https://console.vitehub.dev/page/content.js"
  const context: ViteHubPageToolContext = {
    tool: { id: "content", label: "Content", icon: "", script },
    bar: document.createElement("vitehub-tool"),
    signal: new AbortController().signal,
    open: linked,
    linked,
    createTab,
    createWindow: vi.fn(),
    notice: vi.fn(),
    openTool: vi.fn(),
    menu: vi.fn(),
    onOpen: vi.fn(),
    beforeExit: vi.fn(),
    exit: vi.fn(),
  }
  start(context, script)
  return { bar: context.bar, tab, createTab }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it("says the page has no content marks when a share link opened it", () => {
  page()
  const { tab } = run(true)
  expect(tab.shadowRoot!.textContent).toContain("This page has no content marks. Bind contentField()")
  expect(tab.shadowRoot!.querySelector("a")!.href).toBe("https://vitehub.dev/docs/content/server-api#field-addresses")
})

it("says it for a draft preview without marks", () => {
  page("?vitehub-content-preview=")
  expect(run(false).createTab).toHaveBeenCalledOnce()
})

it("shows nothing on a page without marks that nobody opened for content", () => {
  page()
  expect(run(false).createTab).not.toHaveBeenCalled()
})

it("shows the Draft and Published switch, not the hint, on a marked page", () => {
  page().body.insertAdjacentHTML("beforeend", "<h1 data-content-field=\"posts:hello#title\">Hello</h1>")
  const { bar, createTab } = run(false)
  expect([...bar.shadowRoot!.querySelectorAll("button")].map(button => button.textContent)).toEqual(["Draft", "Published"])
  expect(createTab).not.toHaveBeenCalled()
})
