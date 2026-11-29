// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"

import { closeViteHubPagePill, mountViteHubPagePill, readViteHubPageDock, storedViteHubPageDock, viteHubPageSvgIcon, viteHubPageWindowRoom } from "../src/runtime/page-pill.ts"

import type { ViteHubPagePillOptions, ViteHubPagePillPlace } from "../src/runtime/page-pill.ts"

const storage = { collapsed: "review-collapsed", dock: "review-dock" }

function mount(options: Partial<ViteHubPagePillOptions> = {}) {
  const controller = new AbortController()
  const places: ViteHubPagePillPlace[] = []
  const element = mountViteHubPagePill({
    name: "review-pill",
    label: "review tools",
    mark: viteHubPageSvgIcon("0 0 20 18", "M0 0h20v18H0z", {}),
    slots: ["review"],
    storage,
    onPlace: place => places.push(place),
    signal: controller.signal,
    ...options,
  })
  const mark = element.shadowRoot!.querySelector<HTMLButtonElement>("button.mark")!
  return { element, mark, places, controller }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  document.documentElement.replaceChildren(document.createElement("head"), document.createElement("body"))
})

describe("mountViteHubPagePill", () => {
  it("does not mount or observe when its signal is already aborted", () => {
    const controller = new AbortController()
    controller.abort()
    const observe = vi.spyOn(ResizeObserver.prototype, "observe")
    const onPlace = vi.fn()
    const { element } = mount({ signal: controller.signal, onPlace })
    expect(element.isConnected).toBe(false)
    expect(observe).not.toHaveBeenCalled()
    expect(onPlace).not.toHaveBeenCalled()
  })

  it("removes the pill and disconnects its observer on abort", () => {
    const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect")
    const { element, controller } = mount()
    expect(element.isConnected).toBe(true)
    controller.abort()
    expect(element.isConnected).toBe(false)
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it("cleans up when initial placement aborts the owner", () => {
    const controller = new AbortController()
    const observe = vi.spyOn(ResizeObserver.prototype, "observe")
    const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect")
    const watch = vi.fn()
    const { element } = mount({
      signal: controller.signal,
      onPlace: () => controller.abort(),
      markOnly: { active: () => false, watch },
    })
    expect(element.isConnected).toBe(false)
    expect(observe).not.toHaveBeenCalled()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(watch).not.toHaveBeenCalled()
  })

  it("draws a pill of its own name in the given parent, with its slots and no exit button", () => {
    const parent = document.createElement("div")
    document.body.append(parent)
    const { element, mark } = mount({ parent, slots: ["review", "highlight"] })
    expect(element.localName).toBe("review-pill")
    expect(element.parentNode).toBe(parent)
    expect(element.style.viewTransitionName).toBe("review-pill")
    const toolbar = element.shadowRoot!.querySelector("[role=toolbar]")!
    expect(toolbar.getAttribute("aria-label")).toBe("review tools")
    expect([...toolbar.querySelectorAll("slot")].map(slot => slot.name)).toEqual(["review", "highlight"])
    expect(toolbar.querySelector(".exit")).toBeNull()
    expect([mark.getAttribute("aria-label"), mark.title]).toEqual(["Hide review tools", "Hide review tools. Drag to move."])
  })

  it("starts where the caller says until the browser keeps a place, then the browser wins", () => {
    const first = mount({ initial: { dock: { edge: "left", at: 0 }, collapsed: true } })
    expect([first.element.getAttribute("edge"), first.element.style.getPropertyValue("--at")]).toEqual(["left", "0"])
    expect(first.element.hasAttribute("collapsed")).toBe(true)
    expect(first.places.at(-1)).toMatchObject({ edge: "left", at: 0, collapsed: true })
    first.mark.click()
    // Open differs from the initial state, so the browser keeps it, even when the initial state is collapsed.
    expect(localStorage.getItem(storage.collapsed)).toBe("0")
    first.controller.abort()
    expect(first.element.isConnected).toBe(false)

    localStorage.setItem(storage.dock, JSON.stringify({ edge: "top", at: 30 }))
    const second = mount({ initial: { dock: { edge: "left", at: 0 }, collapsed: true } })
    expect([second.element.getAttribute("edge"), second.element.style.getPropertyValue("--at")]).toEqual(["top", "30"])
    expect(second.element.hasAttribute("collapsed")).toBe(false)
    second.mark.click()
    expect(localStorage.getItem(storage.collapsed)).toBeNull()
  })

  it("adds the exit button after the slots when asked", () => {
    const pressed: boolean[] = []
    const { element } = mount({ exit: { label: "Close review", press: keyboard => pressed.push(keyboard) } })
    const exit = element.shadowRoot!.querySelector<HTMLButtonElement>("button.exit")!
    expect(exit.previousElementSibling?.localName).toBe("slot")
    expect(exit.getAttribute("aria-label")).toBe("Close review")
    expect([element.shadowRoot!.querySelector("button.mark")!.hasAttribute("data-motion-press"), exit.hasAttribute("data-motion-press")]).toEqual([true, true])
    exit.click()
    expect(pressed).toEqual([true])
  })

  it("lets the exit button open a menu next to it instead of pressing", () => {
    const pressed: boolean[] = []
    const menu = document.createElement("vitehub-menu")
    const { element } = mount({ exit: { label: "Close review", press: keyboard => pressed.push(keyboard), menu: () => [menu] } })
    element.shadowRoot!.querySelector<HTMLButtonElement>("button.exit")!.click()
    expect(pressed).toEqual([])
    expect(menu.getRootNode()).toBe(element.shadowRoot)
  })
})

describe("pill while the page asks for the mark", () => {
  const markOnly = { active: () => true, watch: () => {} }
  const shown = (element: HTMLElement) => [element.getAttribute("edge"), element.style.getPropertyValue("--at"), element.hasAttribute("collapsed")]

  it.each([
    [{ edge: "bottom", at: 50 }, "right", "100"],
    [{ edge: "bottom", at: 30 }, "left", "0"],
  ] as const)("opens up the side edge at the corner of its folded mark, clear of a bar centered on the bottom (dock %j)", async (dock, side, corner) => {
    const { element, mark, places } = mount({ initial: { dock }, markOnly })
    expect(shown(element)).toEqual(["bottom", corner, true])
    const toolbar = element.shadowRoot!.querySelector<HTMLElement>("[role=toolbar]")!
    vi.spyOn(toolbar, "offsetHeight", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 40 : 113)
    vi.spyOn(toolbar, "offsetWidth", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 294 : 90)
    const windowDock = { edge: "bottom", at: Number(corner), collapsed: false, thickness: 40 }

    mark.click()
    expect(shown(element)).toEqual([side, "100", false])
    expect(toolbar.getAttribute("aria-orientation")).toBe("vertical")
    expect(places.at(-1)).toEqual({ edge: "bottom", at: Number(corner), collapsed: false, beside: 98 })

    mark.click()
    expect(shown(element)).toEqual([side, "100", true])
    await vi.waitFor(() => expect(shown(element)).toEqual(["bottom", corner, true]))
    expect(places.at(-1)).toEqual(windowDock)
    expect([localStorage.getItem(storage.dock), localStorage.getItem(storage.collapsed)]).toEqual([null, null])
  })

  it("folds to its mark while a shown window has no room next to it, and opens when the window hides", async () => {
    vi.stubGlobal("innerWidth", 360)
    vi.stubGlobal("innerHeight", 320)
    let open = false
    let change = () => {}
    const windows = { shown: () => open, hide: vi.fn(() => { open = false; change() }), watch: (next: () => void) => { change = next } }
    const { element, mark, places } = mount({ initial: { dock: { edge: "bottom", at: 50 } }, markOnly, windows })
    const toolbar = element.shadowRoot!.querySelector<HTMLElement>("[role=toolbar]")!
    vi.spyOn(toolbar, "offsetHeight", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 54 : 244)
    vi.spyOn(toolbar, "offsetWidth", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 300 : 183)
    const folded = { edge: "bottom", at: 100, collapsed: false, thickness: 54 }
    mark.click()
    expect(shown(element)).toEqual(["right", "100", false])

    open = true
    change()
    await vi.waitFor(() => expect(shown(element)).toEqual(["bottom", "100", true]))
    expect(places.at(-1)).toEqual(folded)

    open = false
    change()
    expect(shown(element)).toEqual(["right", "100", false])

    open = true
    change()
    await vi.waitFor(() => expect(shown(element)).toEqual(["bottom", "100", true]))
    mark.click()
    expect(windows.hide).toHaveBeenCalledOnce()
    expect(shown(element)).toEqual(["right", "100", false])
    await vi.waitFor(() => expect(element.style.translate).toBe(""))
    expect(shown(element)).toEqual(["right", "100", false])
    expect([localStorage.getItem(storage.dock), localStorage.getItem(storage.collapsed)]).toEqual([null, null])
  })

  it("keeps the open pill beside or above a window that has room there", () => {
    vi.stubGlobal("innerWidth", 390)
    vi.stubGlobal("innerHeight", 844)
    const windows = { shown: () => true, hide: vi.fn(), watch: () => {} }
    const { element, mark, places } = mount({ initial: { dock: { edge: "bottom", at: 50 } }, markOnly, windows })
    const toolbar = element.shadowRoot!.querySelector<HTMLElement>("[role=toolbar]")!
    vi.spyOn(toolbar, "offsetHeight", "get").mockReturnValue(244)
    vi.spyOn(toolbar, "offsetWidth", "get").mockReturnValue(183)
    mark.click()
    dispatchEvent(new Event("resize"))
    expect(shown(element)).toEqual(["right", "100", false])
    expect(places.at(-1)).toEqual({ edge: "bottom", at: 100, collapsed: false, thickness: 244 })
    expect(windows.hide).not.toHaveBeenCalled()
  })

  it("measures the bottom layout on the first drag move from a temporary side dock", () => {
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1200)
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(676)
    const { element, mark, controller } = mount({ markOnly })
    mark.click()
    const toolbar = element.shadowRoot!.querySelector<HTMLElement>("[role=toolbar]")!
    const bottom = () => element.getAttribute("edge") === "bottom"
    vi.spyOn(toolbar, "offsetWidth", "get").mockImplementation(() => bottom() ? 518 : 40)
    vi.spyOn(mark, "offsetLeft", "get").mockReturnValue(0)
    vi.spyOn(mark, "offsetWidth", "get").mockReturnValue(40)
    vi.spyOn(mark, "getBoundingClientRect").mockReturnValue(new DOMRect(1144, 120, 40, 40))
    vi.spyOn(mark, "setPointerCapture").mockImplementation(() => {})
    mark.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, clientX: 1164, clientY: 140 }))
    mark.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 505, clientY: 650 }))
    mark.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 }))
    controller.abort()
    expect(storedViteHubPageDock(storage.dock)).toEqual({ edge: "bottom", at: 72.2 })
  })

  it("keeps a dock on another edge where the person put it", () => {
    localStorage.setItem(storage.dock, JSON.stringify({ edge: "top", at: 30 }))
    const { element, mark } = mount({ markOnly })
    mark.click()
    expect(shown(element)).toEqual(["top", "30", false])
  })
})

describe("pill folds", () => {
  it("folds to the hexagon by default, or to the bare mark when asked", () => {
    expect(mount().element.hasAttribute("fold")).toBe(false)
    document.documentElement.replaceChildren(document.createElement("head"), document.createElement("body"))
    expect(mount({ fold: "mark" }).element.getAttribute("fold")).toBe("mark")
  })

  it("closes into its collapsed shape without keeping that as the browser's choice", async () => {
    const { element, mark } = mount()
    await closeViteHubPagePill(element)
    expect(element.hasAttribute("collapsed")).toBe(true)
    expect(element.inert).toBe(true)
    expect(mark.getAttribute("aria-expanded")).toBe("true")
    expect(localStorage.getItem(storage.collapsed)).toBeNull()
  })
})

describe("viteHubPageWindowRoom", () => {
  it.each([
    [111, 164, false],
    [183, 244, true],
  ] as const)("leaves the window of a %ix%i pill its minimum size, or the whole screen, at every viewport", (width, height, coarse) => {
    const bar = coarse ? 54 : 38
    const short: string[] = []
    for (let innerWidth = 240; innerWidth <= 1400; innerWidth += 10) {
      for (let innerHeight = 200; innerHeight <= 1000; innerHeight += 10) {
        const room = viteHubPageWindowRoom({ width: innerWidth, height: innerHeight }, { width, height }, coarse)
        if (room.width < Math.min(300, innerWidth - 32) || room.height < Math.min(240, innerHeight - bar - 24)) short.push(`${innerWidth}x${innerHeight}: ${JSON.stringify(room)}`)
      }
    }
    expect(short).toEqual([])
  })

  it.each([
    [360, 320, 183, 244, true, { fit: "fold", width: 328, height: 242 }],
    [320, 360, 183, 244, true, { fit: "fold", width: 288, height: 282 }],
    [640, 280, 183, 244, true, { fit: "beside", width: 417, height: 202 }],
    [390, 844, 183, 244, true, { fit: "above", width: 358, height: 576 }],
    [780, 280, 111, 164, false, { fit: "beside", width: 629, height: 218 }],
  ] as const)("at %ix%i next to a %ix%i pill gives %j", (innerWidth, innerHeight, width, height, coarse, room) => {
    expect(viteHubPageWindowRoom({ width: innerWidth, height: innerHeight }, { width, height }, coarse)).toEqual(room)
  })
})

describe("readViteHubPageDock", () => {
  it.each([
    [{ edge: "right", at: 20 }, { edge: "right", at: 20 }],
    [{ edge: "middle", at: 20 }, undefined],
    [{ edge: "top", at: 101 }, undefined],
    [{ edge: "top", at: Number.NaN }, undefined],
    [null, undefined],
  ])("reads %j", (value, dock) => {
    expect(readViteHubPageDock(value)).toEqual(dock)
  })
})
