// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { defineComponent, Fragment, h, ref } from "vue"
import { expect, it, vi } from "vitest"

import { describeConsoleSchemaFields } from "../src/console/runtime/client/schema-form"
import ConsoleSchemaList from "../src/console/runtime/components/console-schema-list.vue"

vi.mock("@vite-hub/ui", () => ({
  HoldToDelete: defineComponent({
    name: "HoldToDelete",
    props: ["commit"],
    emits: ["delete", "undo"],
    setup: () => () => h("button"),
  }),
  MotionList: defineComponent({
    inheritAttrs: false,
    setup: (_, { attrs, slots }) => () => slots.render?.({ props: { ...attrs, "data-slot": "motion-list" }, children: h(Fragment, slots.default?.()) }),
  }),
}))

it("updates the submitted values before Undo expires and restores rows in list order", async () => {
  const [field] = describeConsoleSchemaFields({
    type: "object",
    properties: { authors: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } } },
  })
  const [ada, lin, cora] = [{ name: "Ada" }, { name: "Lin" }, { name: "Cora" }]
  const values = ref([ada, lin, cora])
  const wrapper = mount(defineComponent({
    setup: () => () => h(ConsoleSchemaList, {
      depth: 0,
      field: { ...field!, item: field!.item! },
      inputId: "authors",
      modelValue: values.value,
      "onUpdate:modelValue": (next: unknown) => { values.value = next as typeof values.value },
    }),
  }), { global: { stubs: { UButton: true, Icon: true } } })
  try {
    const [adaRow, linRow, coraRow] = wrapper.findAllComponents({ name: "HoldToDelete" })
    adaRow!.vm.$emit("delete")
    expect(values.value).toEqual([lin, cora])
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain("Removed Ada")

    linRow!.vm.$emit("delete")
    await wrapper.vm.$nextTick()
    adaRow!.vm.$emit("undo")
    await wrapper.vm.$nextTick()
    linRow!.vm.$emit("undo")
    await wrapper.vm.$nextTick()
    expect(values.value).toEqual([ada, lin, cora])

    coraRow!.vm.$emit("delete")
    await wrapper.vm.$nextTick()
    const submitted = values.value
    coraRow!.props("commit")()
    await wrapper.vm.$nextTick()
    expect(values.value).toBe(submitted)
    expect(wrapper.text()).not.toContain("Removed Cora")
  } finally {
    wrapper.unmount()
  }
})
