<script setup lang="ts">
import "../core/vitehub.css";
import "./document-editor.css";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/vue/segmented-control";
import { computed, ref, watch } from "vue";
import { DocumentHeader } from "../document-header/index.ts";
import { MarkdownEditor } from "../markdown-editor/index.ts";
import type { DocumentEditorEmits, DocumentEditorMode, DocumentEditorProps, DocumentEditorSlots } from "./types.ts";

defineOptions({ name: "DocumentEditor" });
const model = defineModel<string>();
const props = withDefaults(defineProps<DocumentEditorProps>(), {
  mode: undefined,
  defaultMode: "rich",
  modeLabel: "Editor",
  richLabel: "Visual",
  sourceLabel: "Markdown",
});
const emit = defineEmits<DocumentEditorEmits>();
defineSlots<DocumentEditorSlots>();

const markdown = ref(model.value ?? props.defaultValue ?? "");
watch(model, (value) => {
  if (value !== undefined) markdown.value = value;
});
watch(markdown, (value) => {
  if (value !== model.value) model.value = value;
});

const localMode = ref(props.defaultMode);
const mode = computed({
  get: () => props.mode ?? localMode.value,
  set: (value: DocumentEditorMode) => {
    if (value === (props.mode ?? localMode.value)) return;
    if (props.mode === undefined) localMode.value = value;
    emit("update:mode", value);
  },
});

function chooseMode(value: string | null) {
  if (value === "rich" || value === "source") mode.value = value;
}
</script>

<template>
  <div data-slot="document-editor" :data-mode="mode">
    <DocumentHeader v-if="title || $slots.title || $slots.eyebrow || $slots.actions || $slots.properties || $slots.more" :title="title">
      <template v-if="$slots.eyebrow" #eyebrow><slot name="eyebrow" /></template>
      <template v-if="$slots.title" #title><slot name="title" /></template>
      <template v-if="$slots.actions" #actions><slot name="actions" /></template>
      <template v-if="$slots.properties" #default><slot name="properties" /></template>
      <template v-if="$slots.more" #more><slot name="more" /></template>
    </DocumentHeader>

    <div v-if="$slots.toolbar || sourceToggle" data-slot="document-editor-toolbar">
      <slot name="toolbar" :mode="mode" />
      <SegmentedControl v-if="sourceToggle" data-slot="document-editor-mode" :value="mode" :aria-label="modeLabel" @value-change="chooseMode">
        <SegmentedControlIndicator />
        <SegmentedControlItem value="rich">{{ richLabel }}</SegmentedControlItem>
        <SegmentedControlItem value="source">{{ sourceLabel }}</SegmentedControlItem>
      </SegmentedControl>
    </div>

    <div data-slot="document-editor-body">
      <slot name="body" :mode="mode">
        <slot v-if="mode === 'source'" name="source">
          <textarea v-model="markdown" data-slot="document-editor-source" spellcheck="false" :aria-label="sourceLabel" />
        </slot>
        <slot v-else name="editor">
          <MarkdownEditor v-model="markdown" />
        </slot>
      </slot>
    </div>
  </div>
</template>
