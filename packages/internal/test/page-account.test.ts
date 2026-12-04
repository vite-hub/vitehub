// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest"

import { mountViteHubPageAccount } from "../src/runtime/page-account.ts"

import type { ViteHubPageMenuItem } from "../src/runtime/page-account.ts"

afterEach(() => {
  document.body.replaceChildren()
})

it("draws a tool that is on as a checked item, and dots the More button while one is on", () => {
  const pill = document.createElement("div")
  const bar = document.createElement("span")
  pill.append(bar)
  document.body.append(pill)
  let measuring = false
  const items = (): ViteHubPageMenuItem[] => [
    { id: "highlight", label: "Highlight", keys: "B", press: () => {} },
    { id: "measure", label: "Measure", keys: "S", checked: measuring, press: () => {} },
  ]
  const menu = mountViteHubPageAccount({ bar, items: () => [items()], signal: new AbortController().signal })
  const shadow = bar.shadowRoot!
  const more = shadow.querySelector<HTMLButtonElement>("button.who")!
  const item = (id: string) => shadow.querySelector(`[data-item=${id}]`)!

  expect(item("highlight").getAttribute("role")).toBe("menuitem")
  expect(item("measure").getAttribute("role")).toBe("menuitemcheckbox")
  expect(item("measure").getAttribute("aria-checked")).toBe("false")
  expect(item("measure").querySelector("kbd")?.textContent).toBe("S")
  expect(item("measure").getAttribute("aria-keyshortcuts")).toBe("S")
  expect(more.hasAttribute("data-on")).toBe(false)

  measuring = true
  menu.update()
  expect(item("measure").getAttribute("aria-checked")).toBe("true")
  expect(item("measure").querySelectorAll(".end svg")).toHaveLength(1)
  expect(more.hasAttribute("data-on")).toBe(true)
})

it("draws what an item's press changed once the menu closes", () => {
  const bar = document.createElement("span")
  document.body.append(bar)
  let measuring = false
  const menu = mountViteHubPageAccount({
    bar,
    items: () => [[{ id: "measure", label: "Measure", checked: measuring, press: () => {
      measuring = true
      menu.update()
    } }]],
    signal: new AbortController().signal,
  })
  const shadow = bar.shadowRoot!
  const more = shadow.querySelector<HTMLButtonElement>("button.who")!
  const popover = shadow.querySelector<HTMLElement>("[role=menu]")!
  popover.hidePopover = () => {}
  more.setAttribute("aria-expanded", "true")
  shadow.querySelector<HTMLElement>("[data-item=measure]")!.click()
  expect(shadow.querySelector("[data-item=measure]")!.getAttribute("aria-checked")).toBe("false")
  popover.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }))
  expect(shadow.querySelector("[data-item=measure]")!.getAttribute("aria-checked")).toBe("true")
  expect(more.hasAttribute("data-on")).toBe(true)
})
