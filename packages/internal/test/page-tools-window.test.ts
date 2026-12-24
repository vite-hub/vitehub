// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"
import { createViteHubPageWindow, dockViteHubPageWindows, hideViteHubPageWindows, viteHubPageWindowShown, watchViteHubPageWindows } from "../src/runtime/page-tools-window.ts"
import { blockTrustedHtml, dragPointer, stubElementSize } from "./support/dom.ts"

import type { ViteHubPageWindowOptions } from "../src/runtime/page-tools-window.ts"

function createWindow(options: Partial<ViteHubPageWindowOptions> = {}) {
  return createViteHubPageWindow({
    id: "content",
    title: "Content",
    trigger: document.createElement("button"),
    signal: new AbortController().signal,
    ...options,
  })
}

afterEach(() => {
  dockViteHubPageWindows({ edge: "bottom", at: 50 })
  for (const host of document.querySelectorAll("vitehub-window")) host.remove()
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("page tool window", () => {
  it.each([
    ["bottom", "left", 0], ["top", "right", 100],
    ["left", "top", 0], ["right", "bottom", 100],
  ] as const)("hides the immovable %s-docked %s grip at %s%%", (edge, side, at) => {
    dockViteHubPageWindows({ edge, at })
    const window = createWindow()
    const grip = window.body.closest(".window")!.querySelector<HTMLElement>(`.grip.${side}`)!
    expect(grip.hidden).toBe(true)
    dockViteHubPageWindows({ edge, at: 50 })
    expect(grip.hidden).toBe(false)
    window.destroy()
  })

  it.each([
    ["bottom", "left", 20, -10, 650],
    ["top", "right", 80, 10, 650],
    ["left", "top", 20, -10, 450],
    ["right", "bottom", 80, 10, 450],
  ] as const)("keeps the %s-docked %s grip under the pointer at %s%%", (edge, side, at, delta, expected) => {
    dockViteHubPageWindows({ edge, at })
    const window = createWindow()
    const panel = window.body.closest<HTMLElement>(".window")!
    stubElementSize(panel, 600, 400)
    const grip = panel.querySelector<HTMLElement>(`.grip.${side}`)!
    dragPointer(grip, [200, 200], [[200 + delta, 200 + delta]])
    expect(side === "left" || side === "right" ? panel.style.width : panel.style.height).toBe(`${expected}px`)
    window.destroy()
  })

  it("tells a watcher once per change whether a window is shown, and hides them all", async () => {
    const watching = new AbortController()
    const seen: boolean[] = []
    watchViteHubPageWindows(() => seen.push(viteHubPageWindowShown()), watching.signal)
    const onHide = vi.fn()
    const first = createWindow({ id: "first", title: "First", onHide })
    const second = createWindow({ id: "second", title: "Second" })
    first.show()
    await Promise.resolve()
    first.hide()
    second.show()
    await Promise.resolve()
    expect(seen).toEqual([true, true])
    hideViteHubPageWindows()
    await Promise.resolve()
    expect([seen, viteHubPageWindowShown(), onHide.mock.calls.length]).toEqual([[true, true, false], false, 1])
    second.show()
    second.destroy()
    await Promise.resolve()
    expect(seen).toEqual([true, true, false, false])
    watching.abort()
    first.show()
    await Promise.resolve()
    expect([seen.length, viteHubPageWindowShown()]).toEqual([4, true])
    first.destroy()
  })

  it("preserves layout dimensions across restores during the opening scale transition", () => {
    const callbacks: (() => void)[] = []
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { callbacks.push(callback) }
      observe() {}
      disconnect() {}
    })
    for (let load = 0; load < 2; load++) {
      const window = createWindow()
      const panel = window.body.closest<HTMLElement>(".window")!
      stubElementSize(panel, 600, 640)
      vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 576, 614.4))
      if (load > 0) expect([panel.style.width, panel.style.height]).toEqual(["600px", "640px"])
      window.show()
      callbacks[load]!()
      expect(JSON.parse(localStorage.getItem("vitehub-window:content")!)).toEqual({ width: 600, height: 640 })
      window.destroy()
    }
  })

  it.each([false, true])("keeps the same editor and draft through expansion, minimization and reopening (Trusted Types: %s)", (trustedTypes) => {
    if (trustedTypes) blockTrustedHtml()
    const trigger = document.createElement("button")
    document.body.append(trigger)
    const controller = new AbortController()
    const window = createWindow({ trigger, signal: controller.signal })
    const input = document.createElement("textarea")
    window.body.append(input)
    window.show()
    input.value = "A draft that has not saved"
    const host = document.querySelector<HTMLElement>("vitehub-window")!
    expect(host.shadowRoot!.querySelector("[role=dialog]")!.getAttribute("aria-labelledby")).toBe("title")
    expect(host.shadowRoot!.querySelector("#title")!.textContent).toBe("Content")
    expect([...host.shadowRoot!.querySelectorAll("svg")].map(svg => svg.namespaceURI)).toEqual(["http://www.w3.org/2000/svg", "http://www.w3.org/2000/svg"])
    host.shadowRoot!.querySelector<HTMLButtonElement>(".expand")!.click()
    expect(host.shadowRoot!.querySelector(".expanded")).not.toBeNull()
    host.shadowRoot!.querySelector<HTMLButtonElement>(".hide")!.click()
    expect(host.hidden).toBe(true)
    expect(document.activeElement).toBe(trigger)
    window.show()
    expect(window.body.firstChild).toBe(input)
    expect(input.value).toBe("A draft that has not saved")
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true }))
    expect(host.hidden).toBe(true)
    expect(document.activeElement).toBe(trigger)
    controller.abort()
    expect(document.querySelector("vitehub-window")).toBeNull()
  })

  it("moves focus to the window itself and takes the content's color scheme", () => {
    const trigger = document.createElement("button")
    document.body.append(trigger)
    let scheme: "light" | "dark" | undefined = "dark"
    const window = createWindow({ trigger, colorScheme: () => scheme })
    window.show()
    const host = document.querySelector<HTMLElement>("vitehub-window")!
    expect(host.shadowRoot!.activeElement).toBe(host.shadowRoot!.querySelector("[role=dialog]"))
    expect(host.style.colorScheme).toBe("dark")
    scheme = undefined
    dispatchEvent(new StorageEvent("storage", { key: "vitehub-console:appearance" }))
    expect(host.style.colorScheme).toBe("")
    scheme = "light"
    window.syncColorScheme()
    expect(host.style.colorScheme).toBe("light")
  })

  it("leaves out the Expand window button when the tool sets expand: false", () => {
    createWindow({ id: "comments", title: "Comments", expand: false })
    const header = document.querySelector<HTMLElement>("vitehub-window")!.shadowRoot!.querySelector("header")!
    expect([...header.children].map(child => child.getAttribute("aria-label") ?? child.localName)).toEqual(["h2", "Minimize window"])
  })

  it("has an Open in new tab link only when the tool gives the window a URL", () => {
    const signal = new AbortController().signal
    createWindow({ id: "comments", title: "Comments", signal })
    let href: string | undefined = "http://site.test/_vitehub/schedules?record=nightly"
    const window = createWindow({ id: "console", title: "Console", signal, href: () => href })
    const [plain, framed] = [...document.querySelectorAll<HTMLElement>("vitehub-window")].map(host => host.shadowRoot!)
    expect(plain!.querySelector("header a")).toBeNull()
    const link = framed!.querySelector<HTMLAnchorElement>("header a")!
    expect([...framed!.querySelector("header")!.children].map(child => child.getAttribute("aria-label") ?? child.localName)).toEqual(["h2", "Open in new tab", "Expand window", "Minimize window"])
    expect([link.href, link.target, link.rel, link.title, link.hidden]).toEqual([href, "_blank", "noopener", "Open in new tab", false])
    href = "http://site.test/_vitehub/schedules?record=weekly"
    link.dispatchEvent(new PointerEvent("pointerdown", { button: 1 }))
    expect(link.href).toBe(href)
    href = undefined
    window.show()
    expect([link.hidden, link.hasAttribute("href")]).toEqual([true, false])
  })

  it.each([
    ["bottom", "--far", "calc(max(12px,60px) + 40px)"],
    ["left", "--start", "calc(max(12px,60px) + 40px)"],
    ["right", "--start", "calc(max(12px,60px) + 40px)"],
    ["top", "--far", "max(16px,0px)"],
  ] as const)("keeps the window below the whole-page island at the top when docked %s", (edge, property, value) => {
    dockViteHubPageWindows({ edge, at: 50 })
    const window = createWindow()
    const host = document.querySelector<HTMLElement>("vitehub-window")!
    for (const side of ["right", "bottom", "left"]) host.style.setProperty(`--safe-${side}`, "0px")
    host.style.setProperty("--safe-top", "60px")
    expect(getComputedStyle(host).getPropertyValue(property)).toBe(value)
    window.destroy()
  })

  it("keeps the space beside an upright corner pill free at the end the window aligns to", () => {
    const window = createWindow({ id: "beside", title: "Comments" })
    const host = document.querySelector<HTMLElement>("vitehub-window")!
    const space = () => [host.style.getPropertyValue("--beside-start"), host.style.getPropertyValue("--beside-end"), host.style.getPropertyValue("--thickness")]
    dockViteHubPageWindows({ edge: "bottom", at: 100, beside: 98 })
    expect(space()).toEqual(["", "98px", ""])
    dockViteHubPageWindows({ edge: "bottom", at: 0, beside: 46 })
    expect(space()).toEqual(["46px", "", ""])
    dockViteHubPageWindows({ edge: "bottom", at: 0, thickness: 40 })
    expect(space()).toEqual(["", "", "40px"])
    window.destroy()
  })

  it("opens from the edge where the pill docks, follows it, and grows from the side away from the pill", () => {
    const signal = new AbortController().signal
    const first = createWindow({ signal })
    dockViteHubPageWindows({ edge: "right", at: 0, thickness: 120 })
    const second = createWindow({ id: "console", title: "Console", signal })
    const hosts = [...document.querySelectorAll<HTMLElement>("vitehub-window")]
    for (const host of hosts) expect([host.getAttribute("edge"), host.style.getPropertyValue("--at"), host.style.getPropertyValue("--thickness")]).toEqual(["right", "0", "120px"])
    expect(new Set(hosts.map(host => host.style.viewTransitionName)).size).toBe(2)
    const panel = second.body.closest<HTMLElement>(".window")!
    stubElementSize(panel, 600, 400)
    dragPointer(panel.querySelector<HTMLElement>(".grip.left")!, [500, 300], [[450, 300]])
    expect(panel.style.width).toBe("650px")
    dragPointer(panel.querySelector<HTMLElement>(".grip.bottom")!, [500, 700], [[500, 760]])
    expect(panel.style.height).toBe("460px")
    first.destroy()
    second.destroy()
    expect(document.querySelector("vitehub-window")).toBeNull()
  })
})
