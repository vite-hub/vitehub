// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"

import { closeViteHubPagePill, mountViteHubPagePill, noteViteHubPagePill, readViteHubPageDock, storedViteHubPageDock, viteHubPageSvgIcon, viteHubPageWindowRoom } from "../src/runtime/page-pill.ts"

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

it("marks the pill as folding until the shape rests, so the hexagon's ring shows only on the closed shape", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] })
  try {
    const { element, mark } = mount()
    mark.click()
    expect(element.hasAttribute("collapsed")).toBe(true)
    expect(element.hasAttribute("folding")).toBe(true)
    await vi.runAllTimersAsync()
    expect(element.hasAttribute("folding")).toBe(false)
  }
  finally {
    vi.useRealTimers()
  }
})

describe("mountViteHubPagePill", () => {
  it("marks a notice with a dot and names it on the mark, open and collapsed", () => {
    const { element, mark } = mount()
    expect(element.shadowRoot!.querySelector(".notice")).not.toBeNull()
    noteViteHubPagePill(element, "This page shows a draft")
    expect(element.getAttribute("notice")).toBe("This page shows a draft")
    expect([mark.getAttribute("aria-label"), mark.title]).toEqual(["Hide review tools. This page shows a draft", "Hide review tools. This page shows a draft. Drag to move."])
    mark.click()
    expect(element.hasAttribute("collapsed")).toBe(true)
    expect(mark.getAttribute("aria-label")).toBe("Show review tools. This page shows a draft")
    noteViteHubPagePill(element, undefined)
    expect(element.hasAttribute("notice")).toBe(false)
    expect([mark.getAttribute("aria-label"), mark.title]).toEqual(["Show review tools", "Show review tools. Drag to move."])
  })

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

  it("moves the focus from a button that the fold hides to the mark, but leaves it in the window", async () => {
    vi.stubGlobal("innerWidth", 390)
    vi.stubGlobal("innerHeight", 570)
    let change = () => {}
    const windows = { shown: () => true, hide: vi.fn(), watch: (next: () => void) => { change = next } }
    const { element, mark } = mount({ initial: { dock: { edge: "bottom", at: 50 } }, markOnly, windows })
    const toolbar = element.shadowRoot!.querySelector<HTMLElement>("[role=toolbar]")!
    vi.spyOn(toolbar, "offsetHeight", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 54 : 244)
    vi.spyOn(toolbar, "offsetWidth", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 300 : 183)
    const button = Object.assign(document.createElement("button"), { slot: "review", textContent: "Comments" })
    const inWindow = document.body.appendChild(document.createElement("button"))
    element.append(button)
    mark.click()
    expect(shown(element)).toEqual(["right", "100", false])

    inWindow.focus()
    vi.stubGlobal("innerHeight", 440)
    change()
    await vi.waitFor(() => expect(shown(element)).toEqual(["bottom", "100", true]))
    expect(document.activeElement).toBe(inWindow)

    vi.stubGlobal("innerHeight", 570)
    change()
    expect(shown(element)).toEqual(["right", "100", false])
    button.focus()
    vi.stubGlobal("innerHeight", 440)
    dispatchEvent(new Event("resize"))
    await vi.waitFor(() => expect(shown(element)).toEqual(["bottom", "100", true]))
    expect(element.shadowRoot!.activeElement).toBe(mark)
  })

  it("reads the safe area from the pill to choose beside or above", () => {
    vi.stubGlobal("innerWidth", 530)
    vi.stubGlobal("innerHeight", 680)
    const windows = { shown: () => true, hide: vi.fn(), watch: () => {} }
    const { element, mark, places } = mount({ initial: { dock: { edge: "bottom", at: 50 } }, markOnly, windows })
    const toolbar = element.shadowRoot!.querySelector<HTMLElement>("[role=toolbar]")!
    vi.spyOn(toolbar, "offsetHeight", "get").mockReturnValue(244)
    vi.spyOn(toolbar, "offsetWidth", "get").mockReturnValue(183)
    mark.click()
    expect(places.at(-1)).toEqual({ edge: "bottom", at: 100, collapsed: false, beside: 191 })
    element.style.setProperty("--safe-left", "44px")
    element.style.setProperty("--safe-right", "44px")
    dispatchEvent(new Event("resize"))
    expect(places.at(-1)).toEqual({ edge: "bottom", at: 100, collapsed: false, thickness: 244 })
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

  it("folds and opens again when the page bar moves under a shown window, without a resize", async () => {
    vi.stubGlobal("innerWidth", 360)
    vi.stubGlobal("innerHeight", 440)
    const observers = new Set<FakeResizeObserver>()
    class FakeResizeObserver implements ResizeObserver {
      targets = new Set<Element>()
      constructor(readonly callback: ResizeObserverCallback) { observers.add(this) }
      observe(target: Element) { this.targets.add(target) }
      unobserve(target: Element) { this.targets.delete(target) }
      disconnect() { this.targets.clear() }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver)
    const windows = { shown: () => true, hide: vi.fn(), watch: () => {} }
    const { element, mark } = mount({ initial: { dock: { edge: "bottom", at: 50 } }, markOnly, windows })
    const toolbar = element.shadowRoot!.querySelector<HTMLElement>("[role=toolbar]")!
    vi.spyOn(toolbar, "offsetHeight", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 38 : 164)
    vi.spyOn(toolbar, "offsetWidth", "get").mockImplementation(() => element.getAttribute("edge") === "bottom" ? 300 : 111)
    const layout = () => {
      for (const observer of observers) {
        const entries = [...observer.targets].filter(target => target !== toolbar).map(target => ({ target }) as ResizeObserverEntry)
        if (entries.length) observer.callback(entries, observer)
      }
    }
    mark.click()
    expect(shown(element)).toEqual(["right", "100", false])

    document.documentElement.style.setProperty("--vitehub-page-bar", "200px")
    layout()
    await vi.waitFor(() => expect(shown(element)).toEqual(["bottom", "100", true]))

    document.documentElement.style.setProperty("--vitehub-page-bar", "56px")
    layout()
    await vi.waitFor(() => expect(shown(element)).toEqual(["right", "100", false]))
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
    expect(shown(element)).toEqual(["bottom", "72.2", false])
  })

  it("keeps a dock on the bottom edge where the person put it, and opens flat there", () => {
    localStorage.setItem(storage.dock, JSON.stringify({ edge: "bottom", at: 30 }))
    const { element, mark, places } = mount({ markOnly })
    expect(shown(element)).toEqual(["bottom", "30", true])
    mark.click()
    expect(shown(element)).toEqual(["bottom", "30", false])
    expect(element.shadowRoot!.querySelector("[role=toolbar]")!.getAttribute("aria-orientation")).toBe("horizontal")
    expect(places.at(-1)).toMatchObject({ edge: "bottom", at: 30, collapsed: false })
  })

  it("keeps a dock on another edge where the person put it", () => {
    localStorage.setItem(storage.dock, JSON.stringify({ edge: "top", at: 30 }))
    const { element, mark } = mount({ markOnly })
    mark.click()
    expect(shown(element)).toEqual(["top", "30", false])
  })
})

describe("pill folds", () => {
  it("draws the resting hexagon and its ring inline without CSS images", () => {
    const { element } = mount({ initial: { collapsed: true } })
    const shadow = element.shadowRoot!
    expect(shadow.querySelector("style")?.textContent).not.toContain("data:image")
    const hexagon = shadow.querySelector("[role=toolbar] > svg")
    expect(hexagon?.getAttribute("aria-hidden")).toBe("true")
    expect(hexagon?.getAttribute("viewBox")).toBe("0 0 20 18")
    const path = hexagon?.querySelector("path")
    expect(path?.getAttribute("stroke-width")).toBe("2")
    expect(path?.getAttribute("vector-effect")).toBe("non-scaling-stroke")
    expect(shadow.querySelector("style")?.textContent).toContain(`clip-path:path("${path?.getAttribute("d")}")`)
  })

  it("folds to the hexagon by default, or to the bare mark when asked", () => {
    expect(mount().element.hasAttribute("fold")).toBe(false)
    document.documentElement.replaceChildren(document.createElement("head"), document.createElement("body"))
    const { element } = mount({ fold: "mark" })
    expect(element.getAttribute("fold")).toBe("mark")
    expect(element.shadowRoot!.querySelector("[role=toolbar] > svg")).toBeNull()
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

describe("pill while a soft keyboard is up", () => {
  function phone(coarse = true) {
    const viewport = Object.assign(new EventTarget(), { width: 390, height: 780, scale: 1 })
    vi.stubGlobal("visualViewport", viewport)
    const matchMedia = window.matchMedia.bind(window)
    vi.stubGlobal("matchMedia", (query: string) => query.includes("any-pointer: coarse") ? { ...matchMedia(query), matches: coarse } : matchMedia(query))
    const resize = (height: number, scale = 1, width = 390 / scale) => {
      Object.assign(viewport, { height, scale, width })
      viewport.dispatchEvent(new Event("resize"))
    }
    return { resize }
  }

  it("hides while the visual viewport is much shorter than before, and comes back with it", () => {
    const { resize } = phone()
    const { element } = mount()
    expect(element.hasAttribute("keyboard")).toBe(false)
    resize(440)
    expect(element.hasAttribute("keyboard")).toBe(true)
    resize(780)
    expect(element.hasAttribute("keyboard")).toBe(false)
  })

  it("ignores a small change such as the address bar, and a pinch zoom", () => {
    const { resize } = phone()
    const { element } = mount()
    resize(700)
    expect(element.hasAttribute("keyboard")).toBe(false)
    resize(350, 2)
    expect(element.hasAttribute("keyboard")).toBe(false)
  })

  it("hides through focus zoom and returns when the keyboard closes at the same scale", () => {
    const { resize } = phone()
    const { element } = mount()
    resize(294, 1.5, 259.9)
    expect(element.hasAttribute("keyboard")).toBe(true)
    resize(520, 1.5, 259.9)
    expect(element.hasAttribute("keyboard")).toBe(false)
  })

  it("starts a new height baseline when the phone rotates while zoomed", () => {
    const { resize } = phone()
    const { element } = mount()
    resize(220, 2)
    expect(element.hasAttribute("keyboard")).toBe(true)
    resize(195, 2, 390)
    expect(element.hasAttribute("keyboard")).toBe(false)
    resize(120, 2, 390)
    expect(element.hasAttribute("keyboard")).toBe(true)
  })

  it("ignores a short viewport on a screen with no touch", () => {
    const { resize } = phone(false)
    const { element } = mount()
    resize(440)
    expect(element.hasAttribute("keyboard")).toBe(false)
  })

  it("stops listening when the pill goes away", () => {
    const { resize } = phone()
    const { element, controller } = mount()
    controller.abort()
    resize(440)
    expect(element.hasAttribute("keyboard")).toBe(false)
  })
})

describe("viteHubPageWindowRoom", () => {
  const none = { top: 0, right: 0, bottom: 0, left: 0 }

  it.each([
    [111, 164, false],
    [183, 244, true],
  ] as const)("leaves the window of a %ix%i pill its minimum size, or all the room it has, at every viewport and safe area", (width, height, coarse) => {
    const bar = coarse ? 54 : 38
    const short: string[] = []
    for (const safe of [none, { top: 47, right: 0, bottom: 34, left: 0 }, { top: 0, right: 44, bottom: 21, left: 44 }, { top: 60, right: 20, bottom: 30, left: 100 }]) {
      for (let innerWidth = 240; innerWidth <= 1400; innerWidth += 10) {
        for (let innerHeight = 200; innerHeight <= 1000; innerHeight += 10) {
          const room = viteHubPageWindowRoom({ width: innerWidth, height: innerHeight }, { width, height }, coarse, safe)
          const usable = innerWidth - Math.max(16, safe.left) - Math.max(16, safe.right)
          const top = innerWidth > 640 ? Math.max(12, safe.top) + 40 : safe.top
          const aboveBar = innerHeight - top - Math.max(16, safe.bottom) - bar - 8
          if (room.width < Math.min(300, usable) || room.height < Math.min(240, aboveBar)) short.push(`${innerWidth}x${innerHeight} ${JSON.stringify(safe)}: ${JSON.stringify(room)}`)
        }
      }
    }
    expect(short).toEqual([])
  })

  it.each([
    [360, 320, 183, 244, true, none, { fit: "fold", width: 328, height: 242 }],
    [320, 360, 183, 244, true, none, { fit: "fold", width: 288, height: 282 }],
    [640, 280, 183, 244, true, none, { fit: "beside", width: 417, height: 202 }],
    [390, 844, 183, 244, true, none, { fit: "above", width: 358, height: 576 }],
    [780, 280, 111, 164, false, none, { fit: "beside", width: 629, height: 166 }],
    [680, 540, 350, 274, false, none, { fit: "fold", width: 648, height: 426 }],
    [1200, 676, 111, 164, false, { top: 60, right: 0, bottom: 0, left: 0 }, { fit: "beside", width: 1049, height: 514 }],
    [530, 680, 183, 244, true, { top: 0, right: 44, bottom: 0, left: 44 }, { fit: "above", width: 442, height: 412 }],
    [530, 680, 183, 244, true, { top: 47, right: 0, bottom: 34, left: 0 }, { fit: "beside", width: 307, height: 537 }],
  ] as const)("at %ix%i next to a %ix%i pill (coarse %s, safe area %j) gives %j", (innerWidth, innerHeight, width, height, coarse, safe, room) => {
    expect(viteHubPageWindowRoom({ width: innerWidth, height: innerHeight }, { width, height }, coarse, safe)).toEqual(room)
  })

  it.each([
    [320, 360, 111, 164, false, 84, { fit: "fold", width: 288, height: 268 }],
    [320, 360, 183, 244, true, 116, { fit: "fold", width: 288, height: 236 }],
    [1200, 676, 111, 164, false, 84, { fit: "beside", width: 1049, height: 532 }],
    [1200, 676, 111, 164, false, 20, { fit: "beside", width: 1049, height: 562 }],
  ] as const)("at %ix%i next to a %ix%i pill (coarse %s) keeps the window 8px above a %ipx page bar: %j", (innerWidth, innerHeight, width, height, coarse, pageBar, room) => {
    expect(viteHubPageWindowRoom({ width: innerWidth, height: innerHeight }, { width, height }, coarse, none, pageBar)).toEqual(room)
  })

  it.each([
    [300, "beside"],
    [299, "above"],
  ] as const)("puts a window %ipx wide beside the pill only from 300px", (beside, fit) => {
    const inset = (1000 - 111 - 8 - beside) / 2
    expect(viteHubPageWindowRoom({ width: 1000, height: 700 }, { width: 111, height: 164 }, false, { ...none, left: inset, right: inset })).toMatchObject({ fit, width: fit === "beside" ? 300 : 1000 - 2 * inset })
  })

  it.each([
    [240, "above"],
    [239, "fold"],
  ] as const)("puts a window %ipx high above the pill only from 240px", (above, fit) => {
    const sides = { left: 300, right: 300 }
    const top = 700 - 40 - 16 - 164 - 8 - above
    expect(viteHubPageWindowRoom({ width: 1000, height: 700 }, { width: 111, height: 164 }, false, { ...none, ...sides, top }).fit).toBe(fit)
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

describe("pill above a modal dialog", () => {
  function openDialog() {
    const dialog = document.createElement("dialog")
    document.body.append(dialog)
    const matches = dialog.matches.bind(dialog)
    dialog.matches = selector => selector === ":modal" ? dialog.open : matches(selector)
    dialog.showModal()
    return dialog
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  it("moves into an open modal dialog and back when it closes", async () => {
    const { element, controller } = mount()
    const dialog = openDialog()
    await settle()
    expect(element.parentElement).toBe(dialog)
    dialog.close()
    await settle()
    expect(element.parentElement).toBe(document.documentElement)
    expect(element.hasAttribute("popover")).toBe(false)
    controller.abort()
  })

  it("moves into a dialog that was open before it mounted", async () => {
    const dialog = openDialog()
    const { element, controller } = mount()
    expect(element.parentElement).toBe(dialog)
    controller.abort()
    expect(element.isConnected).toBe(false)
  })

  it("comes back when the page removes the open dialog", async () => {
    const { element, controller } = mount()
    const dialog = openDialog()
    await settle()
    dialog.remove()
    await settle()
    expect(element.parentElement).toBe(document.documentElement)
    controller.abort()
  })

  it("stays out of a dialog that is not modal", async () => {
    const { element, controller } = mount()
    const dialog = document.createElement("dialog")
    document.body.append(dialog)
    dialog.show()
    await settle()
    expect(element.parentElement).toBe(document.documentElement)
    controller.abort()
  })
})
