import { EditorContent } from "@tiptap/vue-3";
import { useComarkEditor } from "comark-ui/editor/vue";
import { computed, defineComponent, h, provide, ref, shallowRef, type Component } from "vue";

import { EditorView, useMarkdownEditor } from "../../../src/editor.ts";
import { MarkdownEditor } from "../../../src/markdown-editor.ts";
import { createEditorHandlers, editorHandlersKey, mapEditorItems } from "../../../src/editor/handlers.ts";
import { ViteHubButton, ViteHubDropdownMenu } from "../../../src/ui-sdk/components.ts";
import { EditorDragHandle } from "../../../src/ui-sdk/editor.ts";

const BlockMenuEditor = defineComponent({
  setup() {
    const markdown = ref("# One\n\nTwo\n\nThree\n");
    const { editor } = useComarkEditor(markdown);
    const handlers = computed(createEditorHandlers);
    provide(editorHandlersKey, handlers);
    const block = shallowRef<{ pos: number }>();
    return () => {
      const current = editor.value;
      if (!current) return null;
      const pos = block.value?.pos ?? -1;
      const items = block.value
        ? mapEditorItems(current, [
            [{ icon: "i-lucide-copy", kind: "duplicate", label: "Duplicate", pos }],
            [{ icon: "i-lucide-arrow-up", kind: "moveUp", label: "Move up", pos }, { icon: "i-lucide-arrow-down", kind: "moveDown", label: "Move down", pos }],
            [{ icon: "i-lucide-trash-2", kind: "delete", label: "Delete", pos }],
          ])
        : [];
      return h("div", { class: "fixture" }, [
        h(EditorContent, { class: "vh-markdown-editor-content", editor: current }),
        h(EditorDragHandle, { editor: current, onNodeChange: (node: { pos: number }) => (block.value = node) }, {
          default: ({ onClick, ui }: { onClick: () => void, ui: { handle: () => string } }) => h(ViteHubDropdownMenu, {
            items,
            "onUpdate:open": (open: boolean) => current.chain().setMeta("lockDragHandle", open).run(),
          }, () => h(ViteHubButton, {
            "aria-label": "Block actions",
            class: ui.handle(),
            color: "neutral",
            icon: "i-lucide-grip-vertical",
            size: "xs",
            variant: "ghost",
            onClick,
          })),
        }),
        h("output", { "data-output": "block-menu" }, markdown.value),
      ]);
    };
  },
});

const SwitchEditor = defineComponent({
  setup() {
    const { editor, toolbarItems, menuItems } = useMarkdownEditor(ref("First document"));
    const second = useComarkEditor(ref("Second document"));
    const active = ref(0);
    return () => {
      const current = active.value === 1 ? editor.value : second.editor.value;
      return h("section", { "data-fixture": "switch" }, [
        h("button", { onClick: () => active.value++ }, "Switch document"),
        active.value && current ? h(EditorView, {
          editor: current, toolbar: { items: toolbarItems }, menu: { items: menuItems.value },
        }) : null,
      ]);
    };
  },
});

export const EditorPage: Component = defineComponent({
  setup() {
    const markdown = ref("Hello world\n\nSecond line\n\nThird line\n");
    return () => h("main", [
      h("section", { "aria-label": "MarkdownEditor", "data-fixture": "markdown-editor" }, [
        h(MarkdownEditor, { modelValue: markdown.value, "onUpdate:modelValue": (value: string) => (markdown.value = value) }),
        h("output", { "data-output": "markdown-editor" }, markdown.value),
      ]),
      h("section", { "aria-label": "Block menu", "data-fixture": "block-menu" }, h(BlockMenuEditor)),
      h(SwitchEditor),
    ]);
  },
});
