/**
 * Mount one caller-owned Tiptap editor with its toolbar, slash commands and block handle.
 * The caller owns extensions, persistence and the handlers that the controls inject.
 */
import { EditorContent, type Editor } from "@tiptap/vue-3";
import { typesetCss } from "comark-ui";
import { defineComponent, Fragment, h, type HTMLAttributes, type PropType } from "vue";
import { EditorDragHandle, EditorSuggestionMenu, EditorToolbar } from "../ui-sdk/editor.ts";

type ToolbarOptions = Omit<InstanceType<typeof EditorToolbar>["$props"], "editor" | "layout"> & HTMLAttributes;
type MenuOptions = Omit<InstanceType<typeof EditorSuggestionMenu>["$props"], "editor">;

export const EditorView = defineComponent({
  name: "EditorView",
  inheritAttrs: false,
  props: {
    editor: { required: true, type: Object as PropType<Editor> },
    toolbar: { required: true, type: Object as PropType<ToolbarOptions> },
    menu: { required: true, type: Object as PropType<MenuOptions> },
    typeset: Boolean,
  },
  setup(props, { attrs, slots }) {
    return () => {
      const editor = props.editor;
      const content = h(EditorContent, { ...attrs, editor });
      return h(Fragment, { key: editor.instanceId }, [
        props.typeset
          ? h("div", { class: "vh-markdown-editor-content vh-typeset", "data-slot": "markdown-editor-content" }, [
              h("style", { "data-comark-typeset": "" }, typesetCss),
              content,
            ])
          : content,
        h(EditorToolbar, { ...props.toolbar, editor, layout: "bubble" }, slots),
        h(EditorSuggestionMenu, { ...props.menu, editor }),
        slots.handle ? slots.handle({ editor }) : h(EditorDragHandle, { editor }),
      ]);
    };
  },
});
