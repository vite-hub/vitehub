<script setup lang="ts">
import "../core/vitehub.css";
import "../markdown/markdown.css";
import "./markdown-editor.css";
import "../button/button.css";
import type { AnyExtension } from "@tiptap/core";
import type { Editor } from "@tiptap/vue-3";
import { EditorView, useMarkdownEditor } from "@vite-hub/ui/editor";
import { ref, toRef, watch, type PropType } from "vue";
import type { MarkdownEditorEmits, MarkdownEditorProps, MarkdownEditorSlots } from "./types.ts";

defineOptions({ name: "MarkdownEditor", inheritAttrs: false });
const model = defineModel<string>();
const props = defineProps({
  defaultValue: String,
  editor: Object as PropType<Editor>,
  upload: [String, Function] as PropType<MarkdownEditorProps["upload"]>,
  accept: Function as PropType<MarkdownEditorProps["accept"]>,
  plugins: Array as PropType<MarkdownEditorProps["plugins"]>,
  components: { type: [Object, Boolean] as PropType<MarkdownEditorProps["components"]>, default: undefined },
  field: Function as PropType<MarkdownEditorProps["field"]>,
  extensions: Array as PropType<AnyExtension[]>,
});
const emit = defineEmits<MarkdownEditorEmits>();
defineSlots<MarkdownEditorSlots>();

const markdown = ref(model.value ?? props.defaultValue ?? "");
watch(model, (value) => {
  if (value !== undefined) markdown.value = value;
});
watch(markdown, (value) => {
  if (value !== model.value) model.value = value;
});

const { editor, toolbarItems, menuItems } = useMarkdownEditor(markdown, {
  editor: props.editor,
  upload: toRef(props, "upload"),
  accept: toRef(props, "accept"),
  plugins: props.plugins,
  components: props.components,
  field: props.field,
  extensions: props.extensions,
  onError: event => emit("error", event),
});
</script>

<template>
  <div v-if="editor" v-bind="$attrs" data-slot="markdown-editor" class="vh-markdown-editor">
    <EditorView :editor="editor" typeset :toolbar="{ items: toolbarItems }" :menu="{ items: menuItems }" />
    <slot :editor="editor" />
  </div>
</template>
