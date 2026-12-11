// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { describe, expect, it } from "vitest"
import ConsoleSettings from "../src/console/runtime/components/console-settings.vue"

const sections = [
  { id: "general", label: "General", href: "/settings" },
  { id: "members", label: "Members", href: "/settings/members" },
]

describe("ConsoleSettings", () => {
  it("lays out one centered column when there is no menu", () => {
    const wrapper = mount(ConsoleSettings, { slots: { default: "<p>Card</p>" } })
    expect(wrapper.find(".vitehub-settings").attributes("data-menu")).toBeUndefined()
    expect(wrapper.find("nav").exists()).toBe(false)
  })

  it("keeps the menu column when there are two sections", () => {
    const wrapper = mount(ConsoleSettings, { props: { sections }, slots: { default: "<p>Card</p>" } })
    expect(wrapper.find(".vitehub-settings").attributes("data-menu")).toBe("")
    expect(wrapper.findAll("nav a")).toHaveLength(2)
  })

  it("drops the menu for a single section", () => {
    const wrapper = mount(ConsoleSettings, { props: { sections: sections.slice(0, 1) }, slots: { default: "<p>Card</p>" } })
    expect(wrapper.find(".vitehub-settings").attributes("data-menu")).toBeUndefined()
    expect(wrapper.find("nav").exists()).toBe(false)
  })
})
