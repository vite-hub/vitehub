// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest"

import start from "../src/page/console.ts"

import type { ViteHubPageToolContext } from "@vite-hub/internal/runtime/page-tools-loader"

vi.mock("../src/page/console-link.ts", () => ({
  consoleScriptSource: () => ({ base: "/portal", consoleOrigin: "https://console.vitehub.dev" }),
  consolePageLink: (origin: string, base: string, fields: string[]) => `https://console.vitehub.dev/open?app=${origin}${base}&fields=${fields.join(",")}`,
}))

function context(menu?: ViteHubPageToolContext["menu"]) {
  const bar = document.createElement("vitehub-tool")
  document.body.append(bar)
  const onOpen = vi.fn<ViteHubPageToolContext["onOpen"]>()
  const tool = { id: "console", label: "Console", icon: "", script: "/page-tool.js" }
  const whatTheToolReads: Partial<ViteHubPageToolContext> = { bar, tool, onOpen, ...(menu ? { menu } : {}) }
  void start(whatTheToolReads as ViteHubPageToolContext)
  return { bar, onOpen }
}

afterEach(() => {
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
  const [item] = menu.mock.lastCall![0]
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
