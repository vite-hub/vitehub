<script setup lang="ts">
import "../core/vitehub.css";
import "./editor-preview.css";
import { PencilLine, ScanEye } from "@lucide/vue";
import type { Editor } from "@tiptap/vue-3";
import { computed, defineComponent, ref, shallowRef, useTemplateRef, watch, watchEffect, type PropType } from "vue";
import { BrowserFrame, type BrowserFrameViewport } from "../browser-frame/index.ts";
import { MarkdownEditor } from "../markdown-editor/index.ts";
import { createEditorPreview, type EditorPreviewEdit, type EditorPreviewPlace } from "./core.ts";
import type { EditorPreviewEmits, EditorPreviewProps, EditorPreviewSlots } from "./props.ts";
import type { EditorPreviewExposed } from "./types.ts";

defineOptions({ name: "EditorPreview" });
const props = withDefaults(defineProps<EditorPreviewProps>(), {
  components: undefined,
  editorLabel: "Editor",
  previewLabel: "Preview",
  editLabel: "Edit",
  revealLabel: "Show in preview",
});
const emit = defineEmits<EditorPreviewEmits>();
defineSlots<EditorPreviewSlots>();
const model = defineModel<string>();
const hoveredPath = defineModel<string | undefined>("hoveredPath");
const activePath = defineModel<string | undefined>("activePath");
const viewport = defineModel<BrowserFrameViewport | undefined>("viewport");
const rulers = defineModel<boolean | undefined>("rulers", { default: undefined });
if (hoveredPath.value === undefined) hoveredPath.value = props.defaultHoveredPath;
if (activePath.value === undefined) activePath.value = props.defaultActivePath;

const value = ref(model.value ?? props.defaultValue ?? "");
watch(model, (next) => {
  if (next !== undefined) value.value = next;
});
watch(value, (next) => {
  if (next !== model.value) model.value = next;
});
const update = (next: string) => (value.value = next);
const render = computed(() => ({ value: value.value, hoveredPath: hoveredPath.value, activePath: activePath.value }));
const frame = computed(() => (props.windowUrl ? { controls: ["dots", "address"], url: props.windowUrl } : { "data-slot": "editor-preview-body" }));

const editor = shallowRef<Editor>();
const connect = (next: Editor) => (editor.value = next);
const Connect = defineComponent({
  props: { editor: { required: true, type: Object as PropType<Editor> } },
  setup(connected) {
    watchEffect(() => connect(connected.editor));
    return () => null;
  },
});

const editorPane = useTemplateRef<HTMLElement>("editorPane");
const previewPane = useTemplateRef<HTMLElement>("previewPane");
const edit = shallowRef<EditorPreviewEdit>();
const revealAt = shallowRef<EditorPreviewPlace>();
const preview = createEditorPreview({
  editor: () => editor.value,
  disconnectEditor: (current) => {
    if (editor.value === current) editor.value = undefined;
  },
  editorPane: () => editorPane.value,
  previewPane: () => previewPane.value,
  hoveredPath: () => hoveredPath.value,
  activePath: () => activePath.value,
  setHoveredPath: path => (hoveredPath.value = path),
  setActivePath: path => (activePath.value = path),
  setEdit: next => (edit.value = next),
  setReveal: next => (revealAt.value = next),
});
const { revealInPreview, focusInEditor } = preview;

watch(editor, (current, _, onCleanup) => {
  if (current) onCleanup(preview.connectEditor(current));
}, { immediate: true });
watch([editor, hoveredPath], preview.hoveredChanged, { flush: "post" });
watch([editor, editorPane, activePath], preview.activeChanged, { flush: "post" });
watch([editorPane, previewPane], ([editorElement, previewElement], _, onCleanup) => {
  if (editorElement && previewElement) onCleanup(preview.connect());
}, { flush: "post" });
defineExpose<EditorPreviewExposed>({ revealInPreview, focusInEditor });
</script>

<template>
  <div data-slot="editor-preview" :data-window="windowUrl ? '' : undefined">
    <component :is="windowUrl ? BrowserFrame : 'div'" v-bind="frame">
      <div data-slot="editor-preview-panes">
        <section :aria-label="editorLabel" data-slot="editor-preview-editor">
          <div ref="editorPane" data-slot="editor-preview-editor-scroll">
            <slot name="editor" :connect="connect" :update="update" :value="value">
              <MarkdownEditor v-slot="{ editor: current }" v-model="value" :accept="accept" :components="components" :extensions="extensions" :field="field" :upload="upload" @error="emit('error', $event)">
                <Connect :editor="current" />
              </MarkdownEditor>
            </slot>
            <button
              v-if="revealAt && activePath"
              :aria-label="revealLabel"
              data-slot="editor-preview-reveal"
              :style="{ '--vh-editor-preview-top': revealAt.top }"
              :title="revealLabel"
              type="button"
              @click="revealInPreview(activePath)"
            >
              <ScanEye aria-hidden="true" :stroke-width="1.75" />
            </button>
          </div>
          <div v-if="$slots.status" data-slot="editor-preview-status"><slot name="status" /></div>
        </section>
        <section ref="previewPane" :aria-label="previewLabel" data-slot="editor-preview-preview">
          <slot name="preview" v-bind="render">
            <BrowserFrame v-model:rulers="rulers" v-model:viewport="viewport" :default-rulers="defaultRulers" :default-viewport="defaultViewport" :url="url">
              <slot v-bind="render" />
            </BrowserFrame>
          </slot>
          <button v-if="editor && edit?.path" data-slot="editor-preview-edit" :style="{ '--vh-editor-preview-top': edit.top, '--vh-editor-preview-left': edit.left }" type="button" @click="focusInEditor(edit.path)">
            <PencilLine aria-hidden="true" :stroke-width="1.75" />
            <span>{{ editLabel }}</span>
          </button>
        </section>
      </div>
    </component>
  </div>
</template>
