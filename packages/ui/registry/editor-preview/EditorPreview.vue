<script setup lang="ts">
import "../core/vitehub.css";
import "./editor-preview.css";
import { PencilLine, ScanEye } from "@lucide/vue";
import { Selection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/vue-3";
import { prefersReducedMotion } from "@vite-hub/ui/motion";
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch, watchEffect, type PropType } from "vue";
import { BrowserFrame, type BrowserFrameViewport } from "../browser-frame/index.ts";
import { MarkdownEditor } from "../markdown-editor/index.ts";
import { scrollWithin, sourceBlock, sourceElement, sourceLinkCss, sourceLinkKey, sourceLinkPlugin, sourcePathAt, sourcePathOfText } from "./link.ts";
import type { EditorPreviewEmits, EditorPreviewExposed, EditorPreviewProps, EditorPreviewSlots } from "./types.ts";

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
const editButton = useTemplateRef<HTMLElement>("editButton");
const origin = ref<"editor" | "preview">();
function hover(path: string | undefined, from: "editor" | "preview") {
  origin.value = path ? from : undefined;
  hoveredPath.value = path;
}

function syncActive() {
  const current = editor.value;
  activePath.value = current && editorPane.value?.contains(document.activeElement) ? sourcePathAt(current.state.doc, current.state.selection.from) : undefined;
}
watch(editor, (current, _, onCleanup) => {
  if (!current) return;
  current.registerPlugin(sourceLinkPlugin());
  current.on("selectionUpdate", syncActive);
  onCleanup(() => {
    current.off("selectionUpdate", syncActive);
    if (!current.isDestroyed) current.unregisterPlugin(sourceLinkKey);
  });
}, { immediate: true });
watch([editor, hoveredPath, origin], ([current, path, from]) => {
  if (!current || current.isDestroyed) return;
  const next = from === "editor" ? null : path ?? null;
  if (sourceLinkKey.getState(current.state) !== next) current.view.dispatch(current.state.tr.setMeta(sourceLinkKey, next));
});

function onEditorOver(event: PointerEvent) {
  const view = editor.value?.view;
  if (view && event.target instanceof Node && event.target !== view.dom && view.dom.contains(event.target)) hover(sourcePathAt(view.state.doc, view.posAtDOM(event.target, 0)), "editor");
}
function onEditorFocusOut(event: FocusEvent) {
  if (!(event.relatedTarget instanceof Node && editorPane.value?.contains(event.relatedTarget))) activePath.value = undefined;
}

const frameRoots = () => Array.from(previewPane.value?.querySelectorAll("iframe") ?? []).flatMap(item => item.contentDocument?.documentElement ?? []);
const roots = () => (previewPane.value ? [previewPane.value, ...frameRoots()] : []);
function target(path: string | undefined): HTMLElement | undefined {
  if (!path) return undefined;
  const block = editor.value ? sourceBlock(editor.value.state.doc, path) : undefined;
  const text = block?.node.isTextblock ? block.node.textContent : undefined;
  for (const root of roots()) {
    const element = sourceElement(root, path, text);
    if (element) return element;
  }
}
function mark(name: "active" | "hovered" | "revealed", element: HTMLElement | undefined) {
  for (const root of roots()) {
    for (const old of root.querySelectorAll(`[data-source-${name}]`)) if (old !== element) old.removeAttribute(`data-source-${name}`);
  }
  element?.setAttribute(`data-source-${name}`, "");
}
function applyMarks() {
  const color = previewPane.value && frameRoots().length ? getComputedStyle(previewPane.value).getPropertyValue("--vh-source-link") : "";
  for (const root of frameRoots()) root.style.setProperty("--vh-source-link", color);
  mark("hovered", target(hoveredPath.value));
  mark("active", target(activePath.value));
}

function place(pane: HTMLElement, element: HTMLElement) {
  const paneRect = pane.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  const host = element.ownerDocument.defaultView?.frameElement;
  const outer = host instanceof HTMLElement ? host.getBoundingClientRect() : undefined;
  const scale = outer && host instanceof HTMLElement && host.offsetWidth ? outer.width / host.offsetWidth : 1;
  const top = (outer ? outer.top + rect.top * scale : rect.top) - paneRect.top + pane.scrollTop;
  const right = (outer ? outer.left + rect.right * scale : rect.right) - paneRect.left;
  return { top: `${Math.max(top, pane.scrollTop)}px`, left: `${right}px` };
}
const revealAt = shallowRef<{ top: string }>();
watch(hoveredPath, applyMarks, { flush: "post" });
watch(activePath, (path) => {
  applyMarks();
  const element = target(path);
  if (element) scrollWithin(element, previewPane.value);
  const current = editor.value;
  const block = current && path ? sourceBlock(current.state.doc, path) : undefined;
  const dom = block && current?.view.nodeDOM(block.pos);
  revealAt.value = dom instanceof HTMLElement && editorPane.value ? place(editorPane.value, dom) : undefined;
}, { flush: "post" });

const editTarget = shallowRef<HTMLElement>();
const editAt = shallowRef<{ top: string; left: string }>();
const editPath = shallowRef<string>();
const placeEdit = () => (editAt.value = editTarget.value?.isConnected && previewPane.value ? place(previewPane.value, editTarget.value) : undefined);
const pathOf = (element: HTMLElement) =>
  element.dataset.sourcePath ?? (editor.value ? sourcePathOfText(editor.value.state.doc, element.dataset.sourceText || element.textContent) : undefined);
let leaving: ReturnType<typeof setTimeout> | undefined;
function hoverPreview(element?: HTMLElement) {
  clearTimeout(leaving);
  if (element) {
    editTarget.value = element;
    editPath.value = pathOf(element);
    hover(editPath.value, "preview");
    placeEdit();
    return;
  }
  leaving = setTimeout(() => {
    if (editButton.value && editButton.value === document.activeElement) return;
    editTarget.value = undefined;
    editPath.value = undefined;
    placeEdit();
    if (origin.value === "preview") hover(undefined, "preview");
  }, 150);
}
function instrument(root: HTMLElement) {
  const view = root.ownerDocument.defaultView;
  const linked = (node: EventTarget | null) => (view && node instanceof view.Element ? node.closest<HTMLElement>("[data-source-path], [data-source-text]") ?? undefined : undefined);
  const over = (event: Event) => {
    if (event.target instanceof Node && editButton.value?.contains(event.target)) clearTimeout(leaving);
    else hoverPreview(linked(event.target));
  };
  root.addEventListener("pointerover", over);
  root.addEventListener("focusin", over);
  root.addEventListener("pointerleave", () => hoverPreview());
  root.addEventListener("focusout", () => hoverPreview());
  (root === root.ownerDocument.documentElement ? root.ownerDocument : root).addEventListener("scroll", placeEdit, true);
  root.addEventListener("keydown", (event) => {
    const element = linked(event.target);
    const path = event.key === "Enter" && element === event.target && !element.matches("a[href], button, input, select, textarea") ? pathOf(element) : undefined;
    if (!path) return;
    event.preventDefault();
    focusInEditor(path);
  });
}
const instrumented = new WeakSet<HTMLElement>();
function instrumentFrames() {
  for (const root of frameRoots()) {
    if (instrumented.has(root) || !previewPane.value) continue;
    instrumented.add(root);
    root.append(Object.assign(root.ownerDocument.createElement("style"), { textContent: sourceLinkCss }));
    instrument(root);
  }
}
function refresh() {
  instrumentFrames();
  applyMarks();
}
let observer: MutationObserver | undefined;
onMounted(() => {
  const pane = previewPane.value;
  if (!pane) return;
  instrument(pane);
  pane.addEventListener("load", refresh, true);
  observer = new MutationObserver(refresh);
  observer.observe(pane, { childList: true, subtree: true });
  refresh();
});

let revealed: ReturnType<typeof setTimeout> | undefined;
function revealInPreview(path: string) {
  const element = target(path);
  if (!element) return;
  element.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
  mark("revealed", element);
  clearTimeout(revealed);
  revealed = setTimeout(() => mark("revealed", undefined), 1500);
}
function focusInEditor(path: string) {
  const current = editor.value;
  const block = current ? sourceBlock(current.state.doc, path) : undefined;
  if (!current || !block) return;
  if (block.node.isLeaf) current.chain().focus().setNodeSelection(block.pos).scrollIntoView().run();
  else current.chain().focus(Selection.near(current.state.doc.resolve(block.pos + 1)).from).scrollIntoView().run();
}
onBeforeUnmount(() => {
  observer?.disconnect();
  clearTimeout(leaving);
  clearTimeout(revealed);
});
defineExpose<EditorPreviewExposed>({ revealInPreview, focusInEditor });
</script>

<template>
  <div data-slot="editor-preview" :data-window="windowUrl ? '' : undefined">
    <component :is="windowUrl ? BrowserFrame : 'div'" v-bind="frame">
      <div data-slot="editor-preview-panes">
        <section :aria-label="editorLabel" data-slot="editor-preview-editor">
          <div ref="editorPane" data-slot="editor-preview-editor-scroll" @focusin="syncActive" @focusout="onEditorFocusOut" @pointerleave="hover(undefined, 'editor')" @pointerover="onEditorOver">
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
          <button v-if="editor && editAt && editPath" ref="editButton" data-slot="editor-preview-edit" :style="{ '--vh-editor-preview-top': editAt.top, '--vh-editor-preview-left': editAt.left }" type="button" @click="focusInEditor(editPath)">
            <PencilLine aria-hidden="true" :stroke-width="1.75" />
            <span>{{ editLabel }}</span>
          </button>
        </section>
      </div>
    </component>
  </div>
</template>
