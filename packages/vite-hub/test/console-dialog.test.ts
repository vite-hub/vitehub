// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { expect, it } from "vitest"
import { defineComponent, h, ref } from "vue"
import Dialog from "../src/console/runtime/components/console-dialog.vue"
import Select from "../src/console/runtime/components/console-select.vue"

it("returns focus to the plan picker on the first Escape and closes the dialog on the second", async () => {
  const open = ref(true)
  const wrapper = mount(defineComponent({ setup: () => () => h(Dialog, {
    open: open.value,
    title: "Edit Plan",
    "onUpdate:open": (value: boolean) => { open.value = value },
  }, { body: () => h(Select, { items: ["Free", "Pro"], modelValue: "Free" }) }) }), { attachTo: document.body })
  try {
    const picker = document.querySelector<HTMLButtonElement>("[data-console=select-trigger]")!
    picker.focus()
    picker.click()
    await expect.poll(() => picker.getAttribute("aria-expanded")).toBe("true")
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, composed: true }))
    await expect.poll(() => picker.getAttribute("aria-expanded")).toBe("false")
    await expect.poll(() => document.activeElement).toBe(picker)
    expect(open.value).toBe(true)
    expect(picker.textContent).toContain("Free")
    picker.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, composed: true }))
    await expect.poll(() => open.value).toBe(false)
  } finally {
    wrapper.unmount()
  }
})
