// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import type { HTMLElement, Window } from "happy-dom"
import { h } from "vue"
import { afterEach, describe, expect, it } from "vitest"

import ConsoleTooltip from "../src/console/runtime/components/console-tooltip.vue"

const { document } = globalThis as unknown as Pick<Window, "document">
const wrappers: Array<{ unmount(): void }> = []
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  document.body.innerHTML = ""
})

function render(props: Record<string, unknown>, child = () => h("button", { "aria-label": "Refresh" }), attrs: Record<string, unknown> = {}) {
  const wrapper = mount(ConsoleTooltip, { attachTo: "body", attrs, props, slots: { default: child } })
  wrappers.push(wrapper)
  return wrapper
}

const content = () => document.body.querySelector<HTMLElement>("[data-slot=tooltip-content]")

describe("ConsoleTooltip", () => {
  it("describes its child with the text and the keys, in a tooltip outside the child's parent", async () => {
    const wrapper = render({ text: "Close", kbds: ["esc"] })
    await new Promise(done => setTimeout(done))
    const button = wrapper.get("button")
    expect(button.attributes("type")).toBe("button")
    expect(button.attributes("aria-describedby")).toBe(content()?.id)
    expect(content()?.getAttribute("role")).toBe("tooltip")
    expect(content()?.textContent).toBe("Closeesc")
    expect(content()?.parentElement).toBe(document.body)
  })

  it("gives its attributes to the child and keeps the child's type", () => {
    const wrapper = render({ text: "Send" }, () => h("button", { type: "submit" }, "Send"), { class: "w-full", "aria-haspopup": "menu" })
    const button = wrapper.get("button")
    expect(button.classes()).toContain("w-full")
    expect(button.attributes("aria-haspopup")).toBe("menu")
    expect(button.attributes("type")).toBe("submit")
  })

  it("gives no type to a link", () => {
    const wrapper = render({ text: "Open" }, () => h("a", { href: "/docs" }, "Docs"))
    expect(wrapper.get("a").attributes("type")).toBeUndefined()
  })

  it("neither names nor describes its child when it is disabled or has nothing to show", () => {
    for (const props of [{ text: "Overview", disabled: true }, {}]) {
      const button = render(props).get("button")
      expect(button.attributes("aria-describedby")).toBeUndefined()
      expect(button.attributes("aria-labelledby")).toBeUndefined()
    }
  })
})
