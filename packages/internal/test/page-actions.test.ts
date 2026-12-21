// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest"

import { arrangeViteHubPageActions, mountViteHubPageActions, readViteHubPageActionsLayout } from "../src/runtime/page-actions.ts"

import type { ViteHubPageAction } from "../src/runtime/page-actions.ts"

afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
})

const press = () => {}
const comments: ViteHubPageAction[] = [
  { id: "comments", label: "Comments", icon: "M0 0", keys: "C", group: "Comments", bar: true, named: true, press },
  { id: "prompt", label: "Copy prompt", icon: "M0 0", group: "Comments", bar: true, named: true, press },
]
const share: ViteHubPageAction = { id: "share", label: "Share", icon: "M0 0", bar: true, named: true, press }
const measure: ViteHubPageAction = { id: "measure", label: "Measure", icon: "M0 0", keys: "S", press }

const placed = (rows: ReturnType<typeof arrangeViteHubPageActions>) => rows.map(row => [row.key, row.actions.map(({ action, bar, named }) => `${action.id}:${bar ? "bar" : "menu"}${named ? ":named" : ""}`)])

it("puts the actions of a group in one row, each in its default place", () => {
  expect(placed(arrangeViteHubPageActions([...comments, share, measure], readViteHubPageActionsLayout(null)))).toEqual([
    ["group:Comments", ["comments:bar:named", "prompt:bar:named"]],
    ["share", ["share:bar:named"]],
    ["measure", ["measure:menu"]],
  ])
})

it("keeps the person's order and places, and puts a new action after the row before it in the default order", () => {
  const layout = readViteHubPageActionsLayout(JSON.stringify({ order: ["measure", "group:Comments"], bar: { measure: true, prompt: false }, named: { comments: false } }))
  expect(placed(arrangeViteHubPageActions([...comments, share, measure], layout))).toEqual([
    ["measure", ["measure:bar"]],
    ["group:Comments", ["comments:bar", "prompt:menu:named"]],
    ["share", ["share:bar:named"]],
  ])
})

it("names only the first named action of a short bar on a narrow screen, unless the person chose", () => {
  expect(placed(arrangeViteHubPageActions([...comments, share], readViteHubPageActionsLayout('{"bar":{"share":false}}'), true))).toEqual([
    ["group:Comments", ["comments:bar:named", "prompt:bar"]],
    ["share", ["share:menu"]],
  ])
  expect(placed(arrangeViteHubPageActions([...comments, share], readViteHubPageActionsLayout(null), true))).toEqual([
    ["group:Comments", ["comments:bar", "prompt:bar"]],
    ["share", ["share:bar"]],
  ])
  expect(placed(arrangeViteHubPageActions([...comments, { ...share, bar: false, pressed: true }], readViteHubPageActionsLayout(null), true))[0]).toEqual(["group:Comments", ["comments:bar", "prompt:bar"]])
  expect(placed(arrangeViteHubPageActions([...comments, share], readViteHubPageActionsLayout('{"named":{"share":true}}'), true))[1]).toEqual(["share", ["share:bar:named"]])
})

it("reads anything that is not a layout as the defaults", () => {
  expect(readViteHubPageActionsLayout("{")).toEqual({ order: [], bar: {}, named: {} })
  expect(readViteHubPageActionsLayout('{"order":[1,"a"],"bar":{"a":"yes","b":true}}')).toEqual({ order: ["a"], bar: { b: true }, named: {} })
})

function mount(actions: () => readonly ViteHubPageAction[], shortcuts?: Record<string, string>, reservedKeys: string[] = []) {
  const pill = document.createElement("div")
  const bar = document.createElement("span")
  const menu = document.createElement("span")
  pill.append(bar, menu)
  document.body.append(pill)
  const controller = new AbortController()
  const mounted = mountViteHubPageActions({ bar, menu, storage: "test-layout", actions, ...shortcuts ? { shortcuts, reservedKeys } : {}, signal: controller.signal })
  const panel = menu.shadowRoot!.querySelector<HTMLElement>(".customize")!
  return {
    ...mounted,
    bar: () => [...bar.shadowRoot!.querySelectorAll<HTMLButtonElement>("button[data-action]")].map(button => button.dataset.action),
    menu: () => [...menu.shadowRoot!.querySelectorAll<HTMLButtonElement>("[role^=menuitem]")].map(item => item.dataset.item),
    hidden: () => bar.hidden,
    button: (id: string) => bar.shadowRoot!.querySelector<HTMLButtonElement>(`button[data-action="${id}"]`)!,
    item: (id: string) => menu.shadowRoot!.querySelector<HTMLElement>(`[data-item="${id}"]`)!,
    panel,
    open: () => panel.dispatchEvent(Object.assign(new Event("beforetoggle"), { newState: "open" })),
    check: (selector: string, checked: boolean) => {
      const input = panel.querySelector<HTMLInputElement>(selector)!
      input.checked = checked
      input.dispatchEvent(new Event("change", { bubbles: true }))
    },
  }
}

it("draws the bar and the menu from the layout, and Customize moves an action and names it", () => {
  const pill = mount(() => [...comments, share, measure])
  expect(pill.bar()).toEqual(["comments", "prompt", "share"])
  expect(pill.menu()).toEqual(["measure", "customize"])
  expect(pill.button("comments").textContent).toBe("Comments")

  pill.open()
  pill.check('[data-check="measure"]', true)
  pill.check('[data-check-row="group:Comments"]', false)
  expect(pill.bar()).toEqual(["share", "measure"])
  expect(pill.menu()).toEqual(["comments", "prompt", "customize"])
  expect(pill.button("measure").getAttribute("aria-label")).toBe("Measure")

  pill.panel.querySelector<HTMLButtonElement>('[data-named="measure"]')!.click()
  expect(pill.button("measure").hasAttribute("aria-label")).toBe(false)
  expect(pill.button("measure").textContent).toBe("Measure")
  expect(JSON.parse(localStorage.getItem("test-layout")!)).toMatchObject({ bar: { measure: true, comments: false, prompt: false }, named: { measure: true } })
})

it("changes a shortcut, rejects conflicts, clears it and restores it with the layout", () => {
  const open = () => mount(() => [...comments, measure], { comments: "C", measure: "S" }, ["J"])
  const pill = open()
  pill.open()
  const key = (key: string, shiftKey = false) => new KeyboardEvent("keydown", { key, shiftKey, bubbles: true })
  const bind = (event: KeyboardEvent) => pill.panel.querySelector('[data-shortcut="comments"]')!.dispatchEvent(event)
  bind(key("s"))
  bind(key("j"))
  expect(pill.button("comments").getAttribute("aria-keyshortcuts")).toBe("C")
  bind(key("s", true))
  expect(pill.shortcut(key("c"))).toBeUndefined()
  expect(pill.shortcut(key("s"))?.id).toBe("measure")
  expect(pill.shortcut(key("S", true))?.id).toBe("comments")
  pill.check('[data-check="comments"]', false)
  expect(open().item("comments").getAttribute("aria-keyshortcuts")).toBe("Shift+S")
  bind(key("Backspace"))
  expect(open().shortcut(key("S", true))).toBeUndefined()
  expect(pill.item("comments").hasAttribute("aria-keyshortcuts")).toBe(false)
  pill.panel.querySelector<HTMLButtonElement>("[data-reset]")!.click()
  expect(pill.shortcut(key("c"))?.id).toBe("comments")
  pill.panel.querySelector<HTMLButtonElement>("[data-undo]")!.click()
  expect(pill.shortcut(key("c"))).toBeUndefined()
})

it("stops showing and dispatching a saved shortcut when the app reserves its key", () => {
  const defaults = { comments: "C", measure: "S" }
  const first = mount(() => [...comments, measure], defaults)
  first.open()
  const key = (key: string) => new KeyboardEvent("keydown", { key, bubbles: true })
  first.panel.querySelector('[data-shortcut="comments"]')!.dispatchEvent(key("j"))
  first.panel.querySelector('[data-shortcut="measure"]')!.dispatchEvent(key("c"))
  expect(first.shortcut(key("j"))?.id).toBe("comments")

  const next = mount(() => [...comments, measure], defaults, ["J"])
  next.open()
  expect(next.button("comments").hasAttribute("aria-keyshortcuts")).toBe(false)
  expect(next.shortcut(key("j"))).toBeUndefined()
  expect(next.shortcut(key("c"))?.id).toBe("measure")
  next.panel.querySelector('[data-shortcut="comments"]')!.dispatchEvent(key("m"))
  expect(next.shortcut(key("m"))?.id).toBe("comments")
})

it("moves a row with the arrow keys on its grip and says where it went", () => {
  const pill = mount(() => [...comments, share])
  pill.open()
  pill.panel.querySelector('[data-grip="share"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))
  expect(pill.bar()).toEqual(["share", "comments", "prompt"])
  expect(pill.panel.querySelector("[role=status]")!.textContent).toBe("Share moved to position 1 of 2")
  expect(pill.panel.querySelector('[data-grip="share"]')!.getAttribute("aria-label")).toBe("Move Share, position 1 of 2")
})

it("keeps saved row order when a page offers only some actions", () => {
  const full = () => [...comments, share, measure]
  const moveUp = (pill: ReturnType<typeof mount>, key: string) => {
    pill.panel.querySelector(`[data-grip="${key}"]`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))
  }
  const first = mount(full)
  first.open()
  moveUp(first, "share")
  const partial = mount(() => [...comments, measure])
  partial.open()
  partial.check('[data-check="measure"]', true)
  partial.panel.querySelector<HTMLButtonElement>('[data-named="measure"]')!.click()
  expect(mount(full).bar()).toEqual(["share", "comments", "prompt", "measure"])

  moveUp(partial, "measure")
  expect(mount(full).bar()).toEqual(["share", "measure", "comments", "prompt"])
})

it("resets to the defaults and undoes the reset", () => {
  const pill = mount(() => [...comments, share])
  pill.open()
  pill.check('[data-check="share"]', false)
  expect(pill.bar()).toEqual(["comments", "prompt"])
  pill.panel.querySelector<HTMLButtonElement>("[data-reset]")!.click()
  expect(pill.bar()).toEqual(["comments", "prompt", "share"])
  expect(localStorage.getItem("test-layout")).toBeNull()
  pill.panel.querySelector<HTMLButtonElement>("[data-undo]")!.click()
  expect(pill.bar()).toEqual(["comments", "prompt"])
  expect(pill.panel.querySelector<HTMLButtonElement>("[data-reset]")!.disabled).toBe(false)
})

it("shows an action that is on in the bar while it is on, and hides an empty bar", () => {
  let measuring = false
  const pill = mount(() => [{ ...measure, pressed: measuring }])
  expect(pill.bar()).toEqual([])
  expect(pill.hidden()).toBe(true)
  measuring = true
  pill.update()
  expect(pill.bar()).toEqual(["measure"])
  expect(pill.button("measure").getAttribute("aria-pressed")).toBe("true")
  expect(pill.hidden()).toBe(false)
})

it("shows a count on an action that is not pressed", () => {
  const pill = mount(() => [{ ...comments[0]!, count: 3 }])
  expect(pill.button("comments").querySelector(".count")?.textContent).toBe("3")
})

it("keeps a disabled action in its place and does not run it, in the bar and in the menu", () => {
  let runs = 0
  const step = { id: "previous", label: "Previous", icon: "M0 0", keys: "K", disabled: true, press: () => { runs++ } }
  const pill = mount(() => [{ ...step, bar: true }, { ...step, id: "next", label: "Next", keys: "J" }])
  expect(pill.bar()).toEqual(["previous"])
  expect(pill.button("previous").disabled).toBe(true)
  const item = pill.item("next")
  expect(item.getAttribute("aria-disabled")).toBe("true")
  item.click()
  expect(runs).toBe(0)
})

it("updates a focused menu item's disabled state while More stays open", () => {
  let disabled = false
  let runs = 0
  const pill = mount(() => [{ ...measure, disabled, press: () => { runs++ } }])
  const menu = pill.item("measure").parentElement!
  const toggle = (newState: string) => menu.dispatchEvent(Object.assign(new Event("beforetoggle"), { newState }))
  Object.assign(menu, { hidePopover: () => toggle("closed") })
  toggle("open")
  const item = pill.item("measure")
  item.focus()
  disabled = true
  pill.update()
  expect(item.getAttribute("aria-disabled")).toBe("true")
  expect(menu.getRootNode()).toHaveProperty("activeElement", item)
  item.click()
  expect(runs).toBe(0)
  disabled = false
  pill.update()
  expect(item.getAttribute("aria-disabled")).toBeNull()
  expect(menu.getRootNode()).toHaveProperty("activeElement", item)
  item.click()
  expect(runs).toBe(1)
})
