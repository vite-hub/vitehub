// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { h } from "vue"
import { expect, it, vi } from "vitest"

import { Empty } from "../registry/empty/index.ts"

it("announces the failure once and keeps recovery controls outside the alert", async () => {
  const retry = vi.fn()
  const neutral = mount(Empty, { props: { title: "No matches" } })
  expect(neutral.get('[role="status"]').text()).toBe("No matches")
  const wrapper = mount(Empty, {
    props: { tone: "error", title: "Search unavailable", description: "Browse by section." },
    slots: { actions: () => h("button", { onClick: retry }, "Retry") },
  })
  const alert = wrapper.get('[role="alert"]')
  expect(alert.text()).toContain("Search unavailable")
  expect(alert.text()).toContain("Browse by section.")
  expect(alert.find("button").exists()).toBe(false)
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  await wrapper.get("button").trigger("click")
  expect(retry).toHaveBeenCalledOnce()
})

it("keeps the existing compound layout in control of its content", () => {
  const wrapper = mount(Empty, { slots: { default: () => h("p", "Custom state") } })
  expect(wrapper.text()).toBe("Custom state")
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
})
