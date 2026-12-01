// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { expect, it, vi } from "vitest"
import { defineComponent, h, nextTick, ref } from "vue"

import ConsolePopover from "../src/console/runtime/components/console-popover.vue"
import ConsoleSchemaDateInput from "../src/console/runtime/components/console-schema-date-input.vue"
import ConsoleSelect from "../src/console/runtime/components/console-select.vue"
import ConsoleTooltip from "../src/console/runtime/components/console-tooltip.vue"

it.each([false, true])("uses only visible options for keyboard selection (multiple: %s)", async (multiple) => {
  const value = ref<string | number | (string | number)[] | null | undefined>(multiple ? [] : null)
  const create = vi.fn()
  const wrapper = mount(defineComponent(() => () => h(ConsoleSelect, {
    modelValue: value.value,
    "onUpdate:modelValue": (next: typeof value.value) => { value.value = next },
    "aria-label": "Stage",
    items: ["preview", "staging", "production"],
    search: true,
    multiple,
    create: true,
    onCreate: create,
  })), { attachTo: document.body })
  try {
    const trigger = wrapper.get('[data-console="select-trigger"]')
    const search = () => document.querySelector<HTMLInputElement>('[data-console="select-search"]')!
    const select = async (text: string) => {
      await vi.waitFor(() => expect(search()).not.toBeNull())
      search().value = text
      search().dispatchEvent(new Event("input", { bubbles: true }))
      await nextTick()
      for (const key of ["ArrowUp", "Enter"]) {
        search().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
        await nextTick()
      }
    }
    await trigger.trigger("click")
    await select("stag")
    expect(value.value).toEqual(multiple ? ["staging"] : "staging")
    if (!multiple) await trigger.trigger("click")
    await select("integration")
    expect(create.mock.calls).toEqual([["integration"]])
    expect(value.value).toEqual(multiple ? ["staging"] : "staging")
  } finally {
    wrapper.unmount()
  }
})

it("keeps number and string options distinct", async () => {
  const wrapper = mount(ConsoleSelect, { props: { items: [1, "1"], modelValue: 1 }, attachTo: document.body })
  try {
    await wrapper.get('[data-console="select-trigger"]').trigger("click")
    const options = [...document.querySelectorAll<HTMLElement>('[data-console="select-item"]')]
    expect(options.map(option => option.getAttribute("aria-selected"))).toEqual(["true", "false"])
    expect(new Set(options.map(option => option.id)).size).toBe(2)
    options[1]!.click()
    expect(wrapper.emitted("update:modelValue")).toEqual([["1"]])
  } finally {
    wrapper.unmount()
  }
})

it.each([true, false])("keeps select and popover content in the parent dialog (portal: %s)", async (portal) => {
  const wrapper = mount(defineComponent(() => () => h("div", { role: "dialog" }, [
    h(ConsoleSelect, { items: ["staging"], search: true, "aria-label": "Stage" }),
    h("section", [h(ConsolePopover, { portal, "data-test": "folder-trigger" }, {
      default: () => h(ConsoleTooltip, { text: "New folder" }, { default: () => h("button", "New folder") }),
      content: () => h("input", { "aria-label": "Folder name", autofocus: true }),
    })]),
  ])), { attachTo: document.body })
  try {
    const trigger = wrapper.get('[data-console="select-trigger"]')
    await trigger.trigger("click")
    const search = wrapper.get<HTMLInputElement>('[data-console="select-search"]')
    await vi.waitFor(() => expect(document.activeElement).toBe(search.element))
    await search.setValue("stag")
    expect(search.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))).toBe(false)
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger.element))

    const folder = wrapper.get<HTMLButtonElement>('[data-test="folder-trigger"]')
    folder.element.focus()
    await folder.trigger("click")
    const name = wrapper.get<HTMLInputElement>('[aria-label="Folder name"]')
    expect(wrapper.get("section").element.contains(name.element)).toBe(!portal)
    await vi.waitFor(() => expect(document.activeElement).toBe(name.element))
    await name.setValue("Photos")
    expect(name.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))).toBe(false)
    await vi.waitFor(() => expect(document.activeElement).toBe(folder.element))
  } finally {
    wrapper.unmount()
  }
})

it("keeps UTC time when replacing a date segment", async () => {
  const value = ref<unknown>("2026-11-30T13:45:00.000Z")
  const wrapper = mount(defineComponent(() => () => h(ConsoleSchemaDateInput, {
    id: "timestamp",
    kind: "date-time",
    label: "Timestamp",
    modelValue: value.value,
    "onUpdate:modelValue": (next: unknown) => { value.value = next },
  })), { attachTo: document.body })
  try {
    const month = wrapper.get<HTMLElement>('[aria-label="Timestamp date, month" i]')
    month.element.focus()
    await month.trigger("keydown", { key: "Backspace" })
    expect(value.value).toBeUndefined()
    for (const data of ["1", "2"]) {
      month.element.dispatchEvent(new InputEvent("beforeinput", { data, inputType: "insertText", bubbles: true, cancelable: true }))
      await nextTick()
    }
    expect(value.value).toBe("2026-12-30T13:45:00.000Z")
  } finally {
    wrapper.unmount()
  }
})

it("keeps six week rows in the date calendar, as Nuxt UI's calendar did", async () => {
  const wrapper = mount(ConsoleSchemaDateInput, { props: { id: "day", kind: "date", label: "Day", modelValue: "2026-02-10" }, attachTo: document.body })
  try {
    await wrapper.get<HTMLButtonElement>('[aria-label="Pick day from a calendar"]').trigger("click")
    await nextTick()
    const grid = document.querySelector<HTMLElement>("[data-console=calendar-grid]")
    expect(grid).not.toBeNull()
    expect(grid!.querySelectorAll("tbody tr")).toHaveLength(6)
  } finally {
    wrapper.unmount()
  }
})
