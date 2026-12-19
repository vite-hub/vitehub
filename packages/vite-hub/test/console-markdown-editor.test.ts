// @vitest-environment happy-dom
import { EditorContent } from "@tiptap/vue-3"
import { createContentEditorCodec } from "@vite-hub/content/editor"
import { flushPromises, shallowMount } from "@vue/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type DefineComponent, defineComponent, h } from "vue"

import ConsoleMarkdownEditor from "../src/console/runtime/components/console-markdown-editor.vue"

vi.mock("../src/console/runtime/components/console-comark-component.vue", () => ({ default: { render: () => null } }))
vi.mock("../src/console/runtime/components/console-media-dialog.vue", () => ({ default: { render: () => null } }))
vi.mock("@vite-hub/content/editor", async importOriginal => {
  const actual = await importOriginal<typeof import("@vite-hub/content/editor")>()
  return { ...actual, createContentEditorCodec: vi.fn(actual.createContentEditorCodec) }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function mountEditor(modelValue = "Original\n") {
  type EditorComponent = DefineComponent<{ active?: boolean, collection: string, modelValue: string }>
  const wrapper = shallowMount<typeof ConsoleMarkdownEditor, EditorComponent>(ConsoleMarkdownEditor, {
    props: { active: true, collection: "posts", modelValue },
    global: {
      stubs: {
        EditorView: false, UButton: true, ConsoleMenu: true, EditorDragHandle: true, EditorSuggestionMenu: true,
        EditorToolbar: true, UIcon: true,
      },
    },
  })
  await flushPromises()
  const editor = wrapper.getComponent(EditorContent).props("editor")
  if (!editor) throw new Error("Rich editor did not initialize")
  await vi.waitFor(() => expect(editor.isEditable).toBe(true))
  const codec = vi.mocked(createContentEditorCodec).mock.results.at(-1)!.value
  vi.useFakeTimers()
  return {
    wrapper,
    editor,
    codec,
    serialize: () => codec.toMarkdown(editor.getJSON()),
    commit: async (): Promise<void> => { await wrapper.vm.$.exposed!.commit() },
  }
}

describe("Rich edit commits", () => {
  it("awaits serialization that the debounce already started before a Source switch", async () => {
    const { wrapper, editor, codec, serialize, commit } = await mountEditor()
    const blocked = deferred<string>()
    try {
      editor.commands.insertContentAt(1, { type: "text", text: "Edited " })
      const markdown = await serialize()
      const serializing = vi.spyOn(codec, "toMarkdown").mockReturnValueOnce(blocked.promise)
      await vi.advanceTimersByTimeAsync(120)
      expect(serializing).toHaveBeenCalledOnce()

      let switched = false
      const switching = commit().then(async () => {
        switched = true
        await wrapper.setProps({ active: false })
      })
      await flushPromises()
      expect(switched).toBe(false)
      blocked.resolve(markdown)
      await switching
      expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual([markdown])
    }
    finally {
      blocked.resolve("Original\n")
      await flushPromises()
      wrapper.unmount()
    }
  })

  it("makes Rich read-only while a pending edit commits and restores editability afterward", async () => {
    const { wrapper, editor, codec, serialize, commit } = await mountEditor()
    const blocked = deferred<string>()
    try {
      editor.commands.insertContentAt(1, { type: "text", text: "Edited " })
      const markdown = await serialize()
      vi.spyOn(codec, "toMarkdown").mockReturnValueOnce(blocked.promise)
      const committing = commit()
      expect(editor.isEditable).toBe(false)
      blocked.resolve(markdown)
      await committing
      expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual([markdown])
      expect(editor.isEditable).toBe(true)
    }
    finally {
      blocked.resolve("Original\n")
      await flushPromises()
      wrapper.unmount()
    }
  })

  it("drains an edit queued while an earlier snapshot was being serialized", async () => {
    const { wrapper, editor, codec, serialize, commit } = await mountEditor()
    const blocked = deferred<string>()
    try {
      editor.commands.insertContentAt(1, { type: "text", text: "First " })
      const first = await serialize()
      vi.spyOn(codec, "toMarkdown").mockReturnValueOnce(blocked.promise)
      await vi.advanceTimersByTimeAsync(120)

      editor.commands.insertContentAt(1, { type: "text", text: "Second " })
      const latest = await serialize()
      const committing = commit()
      blocked.resolve(first)
      await committing
      expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual([latest])
    }
    finally {
      blocked.resolve("Original\n")
      await flushPromises()
      wrapper.unmount()
    }
  })

  it("discards an in-flight snapshot after another view replaces the model", async () => {
    const { wrapper, editor, codec, serialize } = await mountEditor()
    const blocked = deferred<string>()
    try {
      editor.commands.insertContentAt(1, { type: "text", text: "Edited " })
      const markdown = await serialize()
      vi.spyOn(codec, "toMarkdown").mockReturnValueOnce(blocked.promise)
      await vi.advanceTimersByTimeAsync(120)
      await wrapper.setProps({ active: false, modelValue: "Source replacement\n" })
      blocked.resolve(markdown)
      await flushPromises()
      expect(wrapper.emitted("update:modelValue")).toBeUndefined()

      await wrapper.setProps({ active: true })
      await vi.waitFor(() => expect(editor.isEditable).toBe(true))
      expect((await serialize()).trimEnd()).toBe("Source replacement")
    }
    finally {
      blocked.resolve("Original\n")
      await flushPromises()
      wrapper.unmount()
    }
  })
})

describe("Block menu", () => {
  const selected = vi.fn()
  const DragHandle = defineComponent({
    setup(_, { slots }) {
      const onClick = () => selected()
      return () => h("div", slots.default?.({ onClick, ui: { handle: () => "" } }))
    },
  })
  const DropdownMenu = defineComponent({
    props: { items: { default: () => [], type: Array } },
    emits: ["update:open"],
    setup(_, { slots }) {
      return () => h("div", slots.default?.({ open: false }))
    },
  })

  it("selects the block under the handle when Enter opens the menu, without a click", async () => {
    const wrapper = shallowMount(ConsoleMarkdownEditor, {
      props: { active: true, collection: "posts", modelValue: "Original\n" },
      global: {
        stubs: {
          EditorView: false, UButton: true, ConsoleMenu: DropdownMenu, EditorDragHandle: DragHandle, EditorSuggestionMenu: true,
          EditorToolbar: true, UIcon: true,
        },
      },
    })
    try {
      await flushPromises()
      const editor = wrapper.getComponent(EditorContent).props("editor")
      await vi.waitFor(() => expect(editor?.isEditable).toBe(true))
      const handle = wrapper.getComponent(DragHandle)
      handle.vm.$emit("nodeChange", { node: { type: "paragraph" }, pos: 0 })
      await flushPromises()
      const menu = await vi.waitFor(() => wrapper.getComponent(DropdownMenu))
      expect(menu.props("items")).toEqual([])
      menu.vm.$emit("update:open", true)
      await flushPromises()
      expect(selected).toHaveBeenCalledOnce()
      expect((menu.props("items") as unknown[]).length).toBeGreaterThan(0)
      menu.vm.$emit("update:open", false)
      await flushPromises()
      expect(selected).toHaveBeenCalledOnce()
      expect(menu.props("items")).toEqual([])
    }
    finally {
      wrapper.unmount()
    }
  })
})

describe("Section links", () => {
  const setHash = (hash: string) => Reflect.set(Reflect.get(globalThis, "location"), "hash", hash)
  afterEach(() => setHash(""))

  it("does not scroll to the linked section after the editor unmounts", async () => {
    setHash("#intro")
    const wrapper = shallowMount(ConsoleMarkdownEditor, {
      props: { active: true, collection: "posts", modelValue: "# Intro\n\nBody\n" },
      global: {
        stubs: {
          EditorView: false, UButton: true, ConsoleMenu: true, EditorDragHandle: true, EditorSuggestionMenu: true,
          EditorToolbar: true, UIcon: true,
        },
      },
    })
    await flushPromises()
    const editor = wrapper.getComponent(EditorContent).props("editor")
    if (!editor) throw new Error("Rich editor did not initialize")
    const chain = vi.spyOn(editor, "chain")
    wrapper.unmount()
    await new Promise(resolve => setTimeout(resolve, 350))
    expect(chain).not.toHaveBeenCalled()
  })
})

describe("Rich edit and page preview links", () => {
  it("outlines the block of a source path and puts the caret in it", async () => {
    const { wrapper, editor } = await mountEditor("First\n\n- one\n- two\n")
    try {
      const exposed = wrapper.vm.$.exposed as { markBlock(path?: string): void, focusBlock(path: string): void }
      exposed.markBlock("1.1")
      expect(editor.view.dom.querySelector("[data-source-hovered]")?.textContent).toBe("two")
      exposed.markBlock()
      expect(editor.view.dom.querySelector("[data-source-hovered]")).toBeNull()
      exposed.focusBlock("1.1")
      expect(editor.state.selection.$from.parent.textContent).toBe("two")
    }
    finally {
      wrapper.unmount()
    }
  })
})
