// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { Schema } from "@tiptap/pm/model"
import { describe, expect, it, vi } from "vitest"

import ConsoleComarkComponent from "../src/console/runtime/components/console-comark-component.vue"

import type { DefineComponent } from "vue"
import type { ConsoleMediaItem, ConsoleMediaPicker } from "../src/console/runtime/client/media"
import type { ConsoleDocumentComponent } from "../src/console/runtime/definitions"

const picker = vi.hoisted(() => ({ current: undefined as ConsoleMediaPicker | undefined }))
vi.mock("../src/console/runtime/client/media", () => ({ useConsoleMediaPicker: () => picker.current }))

vi.mock("@tiptap/vue-3", async () => {
  const { defineComponent, h } = await import("vue")
  const wrapper = defineComponent({ props: { as: String }, setup: (props, { slots }) => () => h(props.as ?? "div", slots.default?.()) })
  const { nodeViewProps } = await vi.importActual<typeof import("@tiptap/vue-3")>("@tiptap/vue-3")
  return { NodeViewContent: wrapper, NodeViewWrapper: wrapper, nodeViewProps }
})

const fieldNote: ConsoleDocumentComponent = {
  kind: "block",
  label: "Field note",
  name: "field-note",
  props: { icon: { store: "media", type: "image" }, title: { type: "string" } },
}

function mountNote(attrs: Record<string, unknown>, definition = fieldNote, extra: Record<string, unknown> = {}) {
  const updateAttributes = vi.fn()
  const wrapper = mount<typeof ConsoleComarkComponent, DefineComponent<{ editable: boolean }>>(ConsoleComarkComponent, {
    props: { actions: () => [], definition, editable: true, editor: { isEditable: true }, node: { attrs: { name: "field-note", props: attrs } }, updateAttributes, ...extra } as never,
    global: {
      stubs: {
        UButton: { inheritAttrs: false, props: ["icon"], template: "<button type=\"button\" :aria-label=\"$attrs['aria-label']\" @click=\"$attrs.onClick\"><slot /></button>" },
        UIcon: true,
        ConsoleInput: { props: ["modelValue"], template: `<input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)">` },
        ConsolePopover: { template: "<div><slot /><slot name=\"content\" /></div>" },
        ConsoleMenu: true,
        Icon: true,
        ConsoleSwitch: true,
      },
    },
  })
  return { updateAttributes, wrapper }
}

describe("Comark component image props", () => {
  it("picks from the Media picker of the field's store and stores the served URL", async () => {
    const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [{ reference: { contentType: "image/webp", pathname: "icons/train.webp" }, src: "icons/train.webp" }])
    picker.current = { pick, resolveSrc: src => `/media/${src}` }
    const { updateAttributes, wrapper } = mountNote({ title: "Book early" })
    await wrapper.get("[aria-label='Choose an image for Icon']").trigger("click")
    await flushPromises()
    expect(pick).toHaveBeenCalledWith({ accept: ["image/*"], files: [], kind: "image", multiple: false, store: "media" })
    expect(updateAttributes).toHaveBeenCalledWith({ props: { icon: "/media/icons/train.webp", title: "Book early" } })
  })

  it("stores the pathname when the store is not served, and keeps the value when the person cancels", async () => {
    const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [{ src: "icons/plane.webp" }])
    picker.current = { pick, resolveSrc: () => undefined }
    const { updateAttributes, wrapper } = mountNote({ icon: "icons/train.webp" })
    expect(wrapper.get("[aria-label='Edit Field note props']").text()).toBe("")
    expect(wrapper.findAll("input").map(input => input.element.value)).toContain("icons/train.webp")
    await wrapper.get("[aria-label='Choose an image for Icon']").trigger("click")
    await flushPromises()
    expect(updateAttributes).toHaveBeenLastCalledWith({ props: { icon: "icons/plane.webp" } })
    pick.mockResolvedValueOnce([])
    await wrapper.get("[aria-label='Choose an image for Icon']").trigger("click")
    await flushPromises()
    expect(updateAttributes).toHaveBeenCalledTimes(1)
  })

  it("follows edit access after load and ignores a pick completed after access ends", async () => {
    let resolve!: (items: ConsoleMediaItem[]) => void
    const promise = new Promise<ConsoleMediaItem[]>(done => { resolve = done })
    picker.current = { pick: () => promise }
    const { updateAttributes, wrapper } = mountNote({})
    const button = wrapper.get("[aria-label='Edit Field note props']")
    await wrapper.setProps({ editable: false })
    expect(button.attributes("disabled")).toBeDefined()
    await wrapper.setProps({ editable: true })
    expect(button.attributes("disabled")).toBeUndefined()
    await wrapper.get("[aria-label='Choose an image for Icon']").trigger("click")
    await wrapper.setProps({ editable: false })
    resolve([{ src: "late.webp" }])
    await flushPromises()
    expect(updateAttributes).not.toHaveBeenCalled()
  })

  it.each([
    ["speaker", ":speaker", "Ada", "Sam"],
    [":speaker", "speaker", "authors.0", "authors.1"],
  ])("shows and keeps %s when a schema changes", async (stored, key, value, next) => {
    const { updateAttributes, wrapper } = mountNote({ [stored]: value }, {
      ...fieldNote, props: { [key]: { type: "string", default: "authors.2" } },
    })
    expect(wrapper.get("[aria-label='Edit Field note props']").text()).toBe("")
    expect(wrapper.get("input").element.value).toBe(value)
    await wrapper.get("input").setValue(next)
    expect(updateAttributes).toHaveBeenCalledWith({ props: { [stored]: next } })
  })

  it("shows the prop as text without a picker", () => {
    picker.current = undefined
    const { wrapper } = mountNote({ icon: "/media/icons/train.webp" })
    expect(wrapper.find("[aria-label='Choose an image for Icon']").exists()).toBe(false)
    expect(wrapper.findAll("input").map(input => input.element.value)).toContain("/media/icons/train.webp")
  })
})

describe("Comark component in the page preview", () => {
  it("shows its block by source path, with its text for pages that do not mark blocks", async () => {
    const schema = new Schema({ nodes: { doc: { content: "block+" }, paragraph: { group: "block", content: "text*" }, text: {} } })
    const doc = schema.node("doc", null, ["Intro", "Body", "Note"].map(text => schema.node("paragraph", null, schema.text(text))))
    const position = doc.child(0).nodeSize + doc.child(1).nodeSize
    const reveal = vi.fn()
    const note = { attrs: { name: "field-note", props: {} }, descendants: (visit: (node: unknown) => boolean) => visit({ isTextblock: true, textContent: " Book early " }) }
    const { wrapper } = mountNote({}, fieldNote, { reveal, node: note, editor: { isEditable: true, state: { doc } }, getPos: () => position })
    await wrapper.get("[aria-label='Show Field note in Live']").trigger("click")
    expect(reveal).toHaveBeenCalledWith({ path: "2", text: ["Book early"] })
  })
})
