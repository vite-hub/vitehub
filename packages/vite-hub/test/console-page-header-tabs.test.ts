// @vitest-environment happy-dom
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { mount } from "@vue/test-utils"
import { expect, it } from "vitest"
import Tabs from "../src/console/runtime/components/console-tabs.vue"

const header = readFileSync(join(import.meta.dirname, "../src/console/runtime/components/console-page-header.vue"), "utf8")

it("styles only the slots that the page tabs render", () => {
  const wrapper = mount(Tabs, { props: { items: [{ value: "users", label: "Users", icon: "i-lucide-users" }], modelValue: "users" } })
  try {
    const rendered = new Set([...wrapper.element.querySelectorAll("[data-slot]")].map(el => el.getAttribute("data-slot")))
    rendered.add(wrapper.element.getAttribute("data-slot"))
    const rules = [...header.matchAll(/^\s*(\.vitehub-page-header__tabs[^{]*)\{/gm)].map(([, selector]) => selector)
    const styled = new Set(rules.flatMap(selector => [...selector.matchAll(/data-slot="([^"]+)"/g)].map(([, slot]) => slot)))
    expect(styled.size).toBeGreaterThan(0)
    expect([...styled].filter(slot => !rendered.has(slot))).toEqual([])
  } finally {
    wrapper.unmount()
  }
})
