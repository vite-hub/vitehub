<script setup lang="ts">
import { Extension } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { Placeholder } from "@tiptap/extensions";
import { NodeSelection, Plugin } from "@tiptap/pm/state";
import { nodeViewProps, useEditor, VueNodeViewRenderer } from "@tiptap/vue-3";
import { Button } from "@ui-sdk/vue/button";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuTrigger } from "@ui-sdk/vue/menu";
import { createContentEditorCodec } from "@vite-hub/content/editor";
import { useCopy } from "@vite-hub/ui";
import { focusSourceBlock, markSourceBlock, sourceLinkPlugin } from "@vite-hub/ui/editor-preview";
import {
  createEditorHandlers,
  EditorDragHandle,
  editorHandlersKey,
  EditorView,
  mapEditorItems,
} from "@vite-hub/ui/editor";
import { computed, defineComponent, h, inject, markRaw, onBeforeUnmount, provide, ref, shallowRef, watch, withKeys } from "vue";

import {
  consoleAppMediaSrc,
  consoleComponentDefaults,
  consoleConvertibleNodes,
  consoleEditorComponents,
  consoleEditorMedia,
  consoleHeadingSlug,
  consoleSlashGroups,
  consoleTurnIntoItems,
} from "../client/editor";
import type { ConsoleBlockTarget } from "../client/preview";
import { consoleMarkdownPaste } from "../client/editor-paste";
import { consoleMarkdownFieldsKey } from "../client/markdown-fields";
import { useConsoleMediaPicker } from "../client/media";
import { useConsoleToast } from "../client/toast";
import ConsoleComarkComponent from "./console-comark-component.vue";
import ConsoleMediaDialog from "./console-media-dialog.vue";
import ConsoleLoading from "./console-loading.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsolePopover from "./console-popover.vue";
import ConsoleTextarea from "./console-textarea.vue";

import type { Editor, JSONContent } from "@tiptap/vue-3";
import type { EditorHandlers, EditorItem, EditorSuggestionMenuItem, EditorToolbarItem } from "@vite-hub/ui/editor";
import type { ConsoleMediaItem, ConsoleMediaPicker } from "../client/media";
import type { ConsoleDocumentComponent } from "../definitions";
import type * as Y from "yjs";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";

const props = defineProps<{
  active?: boolean;
  collection?: string;
  components?: readonly ConsoleDocumentComponent[];
  disabled?: boolean;
  documentId?: string;
  field?: string;
  label?: string;
  live?: { document: Y.Doc, provider: { awareness: unknown }, user: { color: string, id: string, name: string } };
  page?: string;
  reveal?: (target: ConsoleBlockTarget) => void;
}>();

const emit = defineEmits<{
  change: [];
  outline: [headings: Array<{ id: string, level: number, pos: number, text: string }>];
}>();

const model = defineModel<string>({ required: true });
const toast = useConsoleToast();
const clipboard = useCopy();
const lossy = ref<string>();
const sourceField = ref(false);
const editable = ref(Boolean(props.live) && !props.disabled);
const hydrating = ref(!props.live);
let written = model.value;
let loaded = model.value;
let canonical: string | undefined;
let loading = 0;
let loadVersion = 0;
let pending: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> | undefined;
let flushVersion = 0;
let committing = 0;
const fields = props.field ? inject(consoleMarkdownFieldsKey, undefined) : undefined;
const fieldEditor = { commit, pending: () => Boolean(pending || flushing) };
fields?.add(fieldEditor);

const live = props.live;
const components = computed(() => consoleEditorComponents(props.components));
const definitions = computed(() => new Map(components.value.map(component => [component.name, component])));
const codec = createContentEditorCodec();
const templates = shallowRef(new Map<string, JSONContent[]>());
watch(components, async (items, _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  const parsed = new Map<string, JSONContent[]>();
  await Promise.all(items.map(async ({ template }) => {
    if (!template) return;
    const doc = await codec.fromMarkdown(template);
    if (doc.content?.length) parsed.set(template, doc.content);
  }));
  if (current) templates.value = parsed;
}, { immediate: true });
const componentView = VueNodeViewRenderer(defineComponent({
  props: nodeViewProps,
  setup: nodeProps => () => {
    const name = String(nodeProps.node.attrs.name);
    const definition: ConsoleDocumentComponent = definitions.value.get(name) ?? { name, label: name, kind: nodeProps.node.type.name === "comarkInline" ? "inline" : "block", props: {} };
    return h(ConsoleComarkComponent, { ...nodeProps, definition, editable: editable.value, actions: componentActions, reveal: props.reveal });
  },
}));

const providedPicker = useConsoleMediaPicker();
const dialog = ref<InstanceType<typeof ConsoleMediaDialog>>();
const picker: ConsoleMediaPicker = providedPicker ?? { pick: request => dialog.value?.pick(request) ?? Promise.resolve([]) };

function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter(file => file.type.startsWith("image/"));
}

async function insertImages(files: File[], at?: number | NodeSelection): Promise<void> {
  const instance = editor.value;
  if (!instance || !instance.isEditable) return;
  let items: ConsoleMediaItem[];
  try {
    items = await picker.pick({ collection: props.collection, documentId: props.documentId, files, kind: "image", multiple: !(at instanceof NodeSelection) });
  }
  catch {
    toast.error("Couldn't insert the image. Try again.");
    return;
  }
  if (!items.length || instance.isDestroyed || !instance.isEditable) return;
  const images = items.map(item => ({ attrs: { alt: item.alt ?? null, src: item.src, title: item.title ?? null }, type: "image" }));
  const chain = instance.chain().focus();
  if (at instanceof NodeSelection) {
    const current = instance.state.selection;
    if (current instanceof NodeSelection && current.node === at.node) chain.insertContentAt({ from: current.from, to: current.to }, images).run();
  }
  else if (at === undefined) chain.insertContent(images).run();
  else chain.insertContentAt(at, images).run();
}

const sourceLink = Extension.create({ name: "vitehubSourceLink", addProseMirrorPlugins: () => [sourceLinkPlugin()] });

const mediaDrop = Extension.create({
  name: "vitehubMediaDrop",
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        handleClickOn(view, _pos, node, nodePos, _event, direct) {
          if (!direct || !view.editable || node.type.name !== "image") return false;
          const selection = NodeSelection.create(view.state.doc, nodePos);
          view.dispatch(view.state.tr.setSelection(selection));
          void insertImages([], selection);
          return true;
        },
        handleKeyDown(view, event) {
          const { selection } = view.state;
          if (!view.editable || event.key !== "Enter" || !(selection instanceof NodeSelection) || selection.node.type.name !== "image") return false;
          void insertImages([], selection);
          return true;
        },
        handleDrop: (view, event, _slice, moved) => {
          const files = imageFiles(event.dataTransfer?.files);
          if (moved || !files.length) return false;
          event.preventDefault();
          void insertImages(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
          return true;
        },
        handlePaste: (_view, event) => {
          const files = imageFiles(event.clipboardData?.files);
          if (!files.length) return false;
          void insertImages(files);
          return true;
        },
      },
    })];
  },
});

const extensions = codec.extensions().map(extension => extension.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map(extension =>
      extension.name === "image" ? consoleEditorMedia(src => providedPicker?.resolveSrc?.(src) ?? consoleAppMediaSrc(src, props.page, window.location.href)) :
      extension.name === "comarkBlock" || extension.name === "comarkInline"
        ? extension.extend({ addNodeView: () => componentView })
        : extension);
  },
}).configure({
  starterKit: {
    undoRedo: live ? false : undefined,
    trailingNode: false,
    dropcursor: { class: "vitehub-drop-cursor", color: "var(--primary)", width: 2 },
    link: { openOnClick: false },
  },
}));
const editor = useEditor({
  editable: Boolean(props.live) && !props.disabled,
  editorProps: { attributes: { ...(props.field ? { id: props.field } : {}), "aria-label": props.label ?? "Body", "aria-multiline": "true", class: "vitehub-markdown-editor__content", role: "textbox" } },
  extensions: [
    ...extensions,
    Placeholder.configure({
      includeChildren: false,
      placeholder: ({ node }) => (node.type.name === "heading" ? `Heading ${node.attrs.level}` : "Type / for commands"),
      showOnlyCurrent: true,
    }),
    mediaDrop,
    sourceLink,
    consoleMarkdownPaste(codec, () => props.active !== false),
    ...(live ? [
      markRaw(Collaboration.configure({ fragment: markRaw(live.document.getXmlFragment("body")) })),
      markRaw(CollaborationCaret.configure({ provider: live.provider, user: live.user })),
    ] : []),
  ],
  onUpdate: () => {
    if (!loading && !live) schedule();
    if (!loading) emit("change");
    scheduleOutline();
  },
});
const getMarkdown = () => editor.value ? codec.toMarkdown(editor.value.getJSON()) : Promise.resolve(null);

function flush(): Promise<void> {
  if (!flushing) {
    flushing = writeMarkdown().finally(() => {
      flushing = undefined;
      if (pending) void flush();
    });
  }
  return flushing;
}

async function writeMarkdown(): Promise<void> {
  const version = flushVersion;
  if (pending) clearTimeout(pending);
  pending = undefined;
  if (hydrating.value || lossy.value) return;
  const markdown = await getMarkdown();
  if (version !== flushVersion || props.active === false) return;
  if (markdown === null) return;
  const next = markdown === canonical ? loaded : markdown;
  written = next;
  model.value = next;
}

function schedule(): void {
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => void flush(), 120);
}

async function commit(): Promise<void> {
  if (live || (!pending && !flushing)) return;
  committing++;
  setEditable();
  try {
    do { await flush(); } while (pending || flushing);
  }
  finally {
    committing--;
    setEditable();
  }
}

async function load(markdown: string): Promise<void> {
  const instance = editor.value;
  if (!instance) return;
  const token = ++loadVersion;
  loading = token;
  hydrating.value = true;
  lossy.value = undefined;
  flushVersion++;
  if (pending) clearTimeout(pending);
  pending = undefined;
  setEditable();
  try {
    const [document, result] = await Promise.all([codec.fromMarkdown(markdown), codec.verify(markdown)]);
    if (token !== loading || instance.isDestroyed) return;
    instance.chain().setMeta("addToHistory", false).setContent(document, { emitUpdate: false }).run();
    const serialized = await getMarkdown();
    if (token !== loading || instance.isDestroyed) return;
    loaded = markdown;
    written = markdown;
    canonical = serialized ?? undefined;
    if (!result.writable) lossy.value = "The editor cannot keep this Markdown unchanged. Edit this body in Source.";
    publishOutline();
  }
  catch (error) {
    if (token !== loading) return;
    lossy.value = error instanceof Error ? error.message : "The rich editor cannot show part of this Markdown.";
  }
  finally {
    if (token === loading) {
      loading = 0;
      if (props.field && lossy.value) sourceField.value = true;
      hydrating.value = false;
      setEditable();
    }
  }
}

watch(editor, (instance) => {
  if (!instance) return;
  if (!live) {
    void load(model.value);
    return;
  }
  setEditable();
  scheduleOutline();
}, { once: true });

watch(model, (value) => {
  if (live || sourceField.value || value === written) return;
  written = value;
  if (props.active !== false) void load(value);
});

watch(() => props.active, (active) => {
  if (active === false) {
    flushVersion++;
    if (pending) clearTimeout(pending);
    pending = undefined;
    return;
  }
  if (live) return;
  if (model.value !== loaded) void load(model.value);
});

function setEditable(): void {
  editable.value = !committing && !props.disabled && !lossy.value && !hydrating.value;
  editor.value?.setEditable(editable.value, false);
}

watch(() => props.disabled, setEditable);

let outlineTimer: ReturnType<typeof setTimeout> | undefined;
function publishOutline(): void {
  const instance = editor.value;
  if (!instance) return;
  const headings: Array<{ id: string, level: number, pos: number, text: string }> = [];
  instance.state.doc.descendants((node, pos) => {
    if (node.type.name === "heading" && node.textContent.trim()) headings.push({ id: consoleHeadingSlug(node.textContent), level: Number(node.attrs.level) || 1, pos, text: node.textContent });
    return node.type.name !== "heading" && node.type.name !== "paragraph";
  });
  emit("outline", headings);
}
function scheduleOutline(): void {
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(publishOutline, 250);
}

function scrollTo(pos: number): void {
  const instance = editor.value;
  if (!instance) return;
  const dom = instance.view.nodeDOM(pos);
  if (dom instanceof HTMLElement) dom.scrollIntoView({ behavior: "instant", block: "start" });
  instance.chain().focus().setTextSelection(pos + 1).run();
}

function markBlock(path?: string): void {
  if (editor.value) markSourceBlock(editor.value, path);
}

function focusBlock(path: string): void {
  if (editor.value) focusSourceBlock(editor.value, path);
}

function focus(position: "end" | "start" = "start"): void {
  editor.value?.chain().focus(position).run();
}

onBeforeUnmount(() => {
  fields?.delete(fieldEditor);
  loading = 0;
  flushVersion++;
  if (pending) clearTimeout(pending);
  clearTimeout(outlineTimer);
  clearTimeout(sectionTimer);
});

async function markdown(): Promise<string | null> {
  return hydrating.value || lossy.value ? null : await getMarkdown();
}

defineExpose({ commit, focus, focusBlock, markBlock, markdown, scrollTo });

function replaceEmptyBlock(instance: Editor, content: JSONContent) {
  const { $from } = instance.state.selection;
  const empty = $from.depth > 0 && $from.parent.type.name === "paragraph" && $from.parent.content.size === 0;
  return empty
    ? instance.chain().focus().insertContentAt({ from: $from.before(), to: $from.after() }, content)
    : instance.chain().focus().insertContent(content);
}

const customHandlers = {
  component: {
    canExecute: () => true,
    execute: (instance: Editor, item: EditorItem & { component?: string }) => {
      const component = item.component ? definitions.value.get(item.component) : undefined;
      if (!component) return instance.chain();
      const attrs = { name: component.name, props: consoleComponentDefaults(component) };
      if (component.kind === "inline") return instance.chain().focus().insertContent({ attrs, content: [{ text: component.label, type: "text" }], type: "comarkInline" });
      const content = component.template ? templates.value.get(component.template) : [{ type: "paragraph" }];
      return replaceEmptyBlock(instance, { attrs, content, type: "comarkBlock" });
    },
    isActive: () => false,
  },
  image: {
    canExecute: () => true,
    execute: (instance: Editor) => {
      void insertImages([]);
      return instance.chain();
    },
    isActive: (instance: Editor) => instance.isActive("image"),
  },
  table: {
    canExecute: (instance: Editor) => instance.can().insertTable({ cols: 3, rows: 3, withHeaderRow: true }),
    execute: (instance: Editor) => instance.chain().focus().insertTable({ cols: 3, rows: 3, withHeaderRow: true }),
    isActive: (instance: Editor) => instance.isActive("table"),
  },
} satisfies EditorHandlers;
const handlers = computed<EditorHandlers>(() => ({ ...createEditorHandlers(), ...customHandlers }));
provide(editorHandlersKey, handlers);

const insertable = computed(() => components.value.filter(item => !item.template || templates.value.has(item.template)));
const slashItems = computed(() => consoleSlashGroups(insertable.value).map(group => group.map((item): EditorSuggestionMenuItem =>
  "type" in item
    ? { ...item, class: "flex w-full items-center px-2 pt-1.5 pb-1 text-xs font-medium text-muted" }
    : { ...item, class: "relative flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-[13px] text-default outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-75 data-highlighted:bg-elevated/50 data-highlighted:text-highlighted" })));

type ConsoleEditorItem = EditorItem & { icon: string, label: string };
function editorMenuItem(instance: Editor, item: ConsoleEditorItem): ConsoleMenuItem {
  const [action] = mapEditorItems(instance, [item], handlers.value);
  return { ...item, active: action?.active, disabled: action?.disabled, onSelect: action?.onSelect };
}

const turnIntoOpen = ref(false);
const turnInto = consoleTurnIntoItems.map(item => ({ ...item }));
const turnIntoItems = (instance: Editor) => (turnIntoOpen.value ? turnInto.map(item => editorMenuItem(instance, item)) : []);
const currentBlock = (instance: Editor): ConsoleEditorItem =>
  turnInto.find(item => handlers.value[item.kind]?.isActive(instance, item)) ?? { icon: "i-lucide-pilcrow", label: "Text" };
const bubbleItems = computed(() => [
  [{ slot: "turn-into" }],
  [
    { "aria-label": "Bold", icon: "i-lucide-bold", kind: "mark", mark: "bold", tooltip: { kbds: ["meta", "b"], text: "Bold" } },
    { "aria-label": "Italic", icon: "i-lucide-italic", kind: "mark", mark: "italic", tooltip: { kbds: ["meta", "i"], text: "Italic" } },
    { "aria-label": "Strikethrough", icon: "i-lucide-strikethrough", kind: "mark", mark: "strike", tooltip: { kbds: ["meta", "shift", "s"], text: "Strikethrough" } },
    { "aria-label": "Inline code", icon: "i-lucide-code", kind: "mark", mark: "code", tooltip: { kbds: ["meta", "e"], text: "Inline code" } },
  ],
  [{ "aria-label": "Link", icon: "i-lucide-link", slot: "link", tooltip: { text: "Link" } }],
] satisfies EditorToolbarItem[][]);
const focusOnEscape = withKeys(() => editor.value?.commands.focus(), ["esc"]);
const toolbarOptions = computed(() => ({
  items: bubbleItems.value,
  shouldShow: showBubble,
  onKeydown: focusOnEscape,
  ui: {
    root: "vitehub-bubble z-50",
    base: "flex items-stretch gap-0.5 rounded-lg border-0 bg-(--vh-floating) p-1 shadow-(--vh-shadow-floating) backdrop-blur-md",
    group: "flex items-center gap-0.5",
    separator: "w-px self-stretch bg-(--ui-border)",
  },
}));
const menuOptions = computed(() => ({
  items: slashItems.value,
  filterFields: ["label", "keywords"],
  limit: 24,
  ui: { content: "vitehub-slash-menu w-72 max-w-72 max-h-[min(24rem,var(--available-height))] scroll-py-1 overflow-y-auto rounded-xl bg-(--vh-floating) text-default shadow-(--vh-shadow-floating) backdrop-blur-md" },
}));

function menuTrigger(trigger: Record<string, unknown>): Record<string, unknown> {
  const { "data-slot": _slot, ...rest } = trigger;
  return rest;
}

function showBubble({ editor: instance, state, view }: { editor: Editor, state: Editor["state"], view: Editor["view"] }): boolean {
  const inBubble = document.activeElement instanceof Element && Boolean(document.activeElement.closest(".vitehub-bubble"));
  if ((!view.hasFocus() && !inBubble) || state.selection.empty || !instance.isEditable) return false;
  if (instance.isActive("image") || instance.isActive("codeBlock")) return false;
  return !("node" in state.selection);
}

const linkOpen = ref(false);
const linkHref = ref("");
function openLink(open: boolean): void {
  linkOpen.value = open;
  if (open) linkHref.value = String(editor.value?.getAttributes("link").href ?? "");
}
function applyLink(): void {
  const instance = editor.value;
  if (!instance) return;
  const href = linkHref.value.trim();
  const chain = instance.chain().focus().extendMarkRange("link");
  if (href) chain.setLink({ href }).run();
  else chain.unsetLink().run();
  linkOpen.value = false;
}

const blockMenuOpen = ref(false);
const handleNode = shallowRef<{ node: JSONContent | null, pos: number }>();
function componentActions(getPos: () => number | undefined): ConsoleMenuItem[][] {
  return editor.value ? blockItems(editor.value, getPos) : [];
}

function blockItems(instance: Editor, componentPos?: () => number | undefined): ConsoleMenuItem[][] {
  if (!componentPos && !blockMenuOpen.value) return [];
  const handle = handleNode.value;
  const type = componentPos ? "comarkBlock" : handle?.node?.type;
  const getPos = componentPos ?? (() => handle?.pos);
  if (!type || getPos() === undefined) return [];
  const action = (item: ConsoleEditorItem) => editorMenuItem(instance, { ...item, get pos() { return getPos(); } });
  function copy() {
    const pos = getPos();
    if (pos !== undefined) void copyLink(instance, pos);
  }
  return [
    [
      ...(consoleConvertibleNodes.has(type) ? [{ children: turnInto.map(item => editorMenuItem(instance, item)), icon: "i-lucide-repeat-2", label: "Turn into" }] : []),
      action({ icon: "i-lucide-copy-plus", kind: "duplicate", label: "Duplicate" }),
      { icon: "i-lucide-link", label: "Copy link", onSelect: copy },
    ],
    [
      action({ icon: "i-lucide-arrow-up", kind: "moveUp", label: "Move up" }),
      action({ icon: "i-lucide-arrow-down", kind: "moveDown", label: "Move down" }),
    ],
    [{ ...action({ icon: "i-lucide-trash-2", kind: "delete", label: "Delete" }), color: "error" }],
  ];
}

async function copyLink(instance: Editor, pos: number): Promise<void> {
  let anchor = "";
  instance.state.doc.forEach((node, offset) => {
    if (offset <= pos && node.type.name === "heading" && node.textContent.trim()) anchor = consoleHeadingSlug(node.textContent);
  });
  const url = new URL(window.location.href);
  url.hash = anchor;
  if (await clipboard.copy(url.toString())) toast.show({ title: anchor ? "Link to section copied" : "Link copied" });
  else toast.error("Couldn't copy the link.");
}

function insertBelow(instance: Editor | undefined, onClick: () => { pos: number } | undefined): void {
  if (!instance) return;
  const node = onClick();
  if (!node) return;
  instance.view.focus();
  handlers.value.suggestion?.execute(instance, { pos: node.pos }).run();
}

function toggleBlockMenu(instance: Editor, open: boolean, select: () => unknown): void {
  blockMenuOpen.value = open;
  if (open) select();
  instance.chain().setMeta("lockDragHandle", open).run();
}

let sectionTimer: ReturnType<typeof setTimeout> | undefined;
watch(editor, (instance) => {
  if (!instance || !window.location.hash) return;
  const target = decodeURIComponent(window.location.hash.slice(1));
  clearTimeout(sectionTimer);
  sectionTimer = setTimeout(() => {
    instance.state.doc.forEach((node, offset) => {
      if (node.type.name === "heading" && consoleHeadingSlug(node.textContent) === target) scrollTo(offset);
    });
  }, 300);
}, { once: true });
</script>

<template>
  <section class="vitehub-markdown-editor relative" :class="field ? 'vitehub-markdown-editor--field' : ''" :aria-label="label ?? 'Body'">
    <ConsoleLoading v-if="hydrating" label="Loading editor…" />
    <p v-if="lossy" class="mb-4 flex items-start gap-2 rounded-md bg-elevated/60 px-3 py-2 text-[13px] text-muted" role="status">
      <Icon name="i-lucide-lock" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span v-if="sourceField">The rich editor cannot keep this Markdown unchanged. Edit the Markdown source below.</span>
      <span v-else>Read-only here. {{ lossy }} Switch to Source to read or edit the Markdown.</span>
    </p>
    <ConsoleTextarea
      v-if="sourceField"
      :id="field"
      v-model="model"
      :aria-label="label"
      :disabled
      class="w-full"
      textarea-class="font-mono"
      spellcheck="false"
    />
    <EditorView
      v-else-if="editor"
      :editor="editor"
      :aria-busy="hydrating"
      :hidden="hydrating"
      :toolbar="toolbarOptions"
      :menu="menuOptions"
    >
      <template #turn-into>
        <Menu :modal="false" @update:open="turnIntoOpen = $event">
          <MenuTrigger>
            <template #render="{ props: trigger }">
              <Button v-bind="menuTrigger(trigger)" data-variant="ghost" data-size="sm">
                <Icon :name="currentBlock(editor).icon" data-slot="leadingIcon" />
                <span data-slot="label">{{ currentBlock(editor).label }}</span>
                <Icon name="i-lucide-chevron-down" data-slot="trailingIcon" />
              </Button>
            </template>
          </MenuTrigger>
          <!-- Opaque: a blurred menu inside the blurred bubble cannot blur the page behind both. -->
          <MenuContent class="console-menu bg-default backdrop-blur-none" side="bottom" align="start" :side-offset="8" :collision-padding="8">
            <div class="console-menu__viewport" role="presentation">
              <MenuGroup class="console-menu__group">
                <MenuGroupLabel class="console-menu__label">Turn into</MenuGroupLabel>
                <MenuItem
                  v-for="item in turnIntoItems(editor)"
                  :key="item.label"
                  :class="['console-menu__item', { 'console-menu__item--active': item.active }]"
                  :disabled="item.disabled"
                  :label="item.label"
                  @select="item.onSelect?.($event)"
                >
                  <Icon v-if="item.icon" :name="item.icon" class="console-menu__icon" />
                  <span class="console-menu__wrapper"><span class="console-menu__item-label">{{ item.label }}</span></span>
                </MenuItem>
              </MenuGroup>
            </div>
          </MenuContent>
        </Menu>
      </template>
      <template #link>
        <ConsolePopover :open="linkOpen" :portal="false" align="start" side="bottom" :side-offset="8" @update:open="openLink">
          <Button
            aria-label="Link"
            :data-variant="(editor.isActive('link')) ? 'soft' : 'ghost'"
            data-size="sm"
            data-square
          >
            <Icon name="i-lucide-link" data-slot="leadingIcon" />
          </Button>
          <template #content>
            <form class="flex w-72 items-center gap-1 p-1" @submit.prevent="applyLink">
              <ConsoleInput v-model="linkHref" autofocus class="flex-1" variant="none" placeholder="Paste a link, or /about" aria-label="Link URL" />
              <Button aria-label="Apply link" data-variant="ghost" data-size="xs" data-square type="submit"><Icon name="i-lucide-corner-down-left" data-slot="leadingIcon" /></Button>
              <Button v-if="editor.isActive('link')" aria-label="Remove link" data-variant="ghost" data-size="xs" data-square @click="linkHref = ''; applyLink()"><Icon name="i-lucide-link-2-off" data-slot="leadingIcon" /></Button>
            </form>
          </template>
        </ConsolePopover>
      </template>
      <template #handle>
        <EditorDragHandle
          v-if="editable"
          v-slot="{ ui, onClick }"
          :editor="editor"
          :ui="{ root: 'vitehub-block-handle hidden items-center justify-center sm:flex', handle: 'cursor-grab px-0.5 text-dimmed hover:text-highlighted' }"
          @node-change="handleNode = $event"
        >
          <Button
            class="cursor-pointer px-0.5 text-dimmed hover:text-highlighted"
            aria-label="Insert block below"
            data-variant="ghost"
            data-size="xs"
            data-square
            @click.stop="insertBelow(editor, onClick)"
          >
            <Icon name="i-lucide-plus" data-slot="leadingIcon" />
          </Button>
          <ConsoleMenu
            v-slot="{ open }"
            :modal="false"
            :items="blockItems(editor)"
            :content="{ side: 'left', align: 'start' }"
            :ui="{ content: 'w-52' }"
            @update:open="toggleBlockMenu(editor, $event, onClick)"
          >
            <Button
              :class="ui.handle()"
              aria-label="Block actions. Drag to move."
              :data-variant="open ? 'soft' : 'ghost'"
              data-size="xs"
              data-square
            >
              <Icon name="i-lucide-grip-vertical" data-slot="leadingIcon" />
            </Button>
          </ConsoleMenu>
        </EditorDragHandle>
      </template>
    </EditorView>
    <div v-else class="vitehub-markdown-editor__content text-dimmed">Loading editor…</div>
    <ConsoleMediaDialog v-if="!providedPicker" ref="dialog" />
  </section>
</template>

<style>
/* The writing surface shows focus with its caret, as a document does, not with a ring around the whole body. */
.vitehub-markdown-editor__content {
  color: var(--ui-text);
  font-size: 0.9375rem;
  line-height: 1.6;
  min-height: 40vh;
  outline: none;
  padding-bottom: 30vh;
}

.vitehub-markdown-editor--field .vitehub-markdown-editor__content {
  border-radius: 0.375rem;
  font-size: 0.875rem;
  min-height: 4.5rem;
  padding: 0.375rem 0.625rem;
}

.vitehub-markdown-editor--field .vitehub-markdown-editor__content:hover,
.vitehub-markdown-editor--field .vitehub-markdown-editor__content:focus { background: var(--ui-bg-elevated); }

.vitehub-markdown-editor__content > * + * { margin-top: 0.625rem; }
.vitehub-markdown-editor__content > :first-child { margin-top: 0; }

.vitehub-markdown-editor__content :is(h1, h2, h3, h4) {
  color: var(--foreground);
  font-weight: 600;
}

.vitehub-markdown-editor__content h1 { font-size: 1.5rem; letter-spacing: -0.02em; line-height: 2rem; margin-top: 2rem; }
.vitehub-markdown-editor__content h2 { font-size: 1.25rem; letter-spacing: -0.01em; line-height: 1.75rem; margin-top: 1.75rem; }
.vitehub-markdown-editor__content h3 { font-size: 1.0625rem; line-height: 1.5rem; margin-top: 1.25rem; }
.vitehub-markdown-editor__content h4 { font-size: 0.9375rem; margin-top: 1rem; }

.vitehub-markdown-editor__content :is(ul, ol) { padding-inline-start: 1.5rem; }
.vitehub-markdown-editor__content ul { list-style: disc; }
.vitehub-markdown-editor__content ol { list-style: decimal; }
.vitehub-markdown-editor__content li { margin-block: 0.125rem; padding-inline-start: 0.25rem; }
.vitehub-markdown-editor__content li::marker { color: var(--ui-text-dimmed); }

.vitehub-markdown-editor__content blockquote {
  border-inline-start: 2px solid var(--foreground);
  padding-inline-start: 1rem;
}

.vitehub-markdown-editor__content a {
  color: var(--foreground);
  text-decoration: underline;
  text-decoration-color: var(--ui-border-accented);
  text-underline-offset: 3px;
}

.vitehub-markdown-editor__content code {
  background: var(--muted);
  border-radius: calc(var(--radius) * 1.5);
  font-family: var(--font-mono);
  font-size: 0.85em;
  padding: 0.1em 0.3em;
}

.vitehub-markdown-editor__content pre {
  background: var(--ui-bg-muted);
  border-radius: calc(var(--radius) * 2);
  box-shadow: inset 0 0 0 1px var(--border);
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.25rem;
  overflow-x: auto;
  padding: 0.75rem 1rem;
}

.vitehub-markdown-editor__content pre code { background: none; padding: 0; }

.vitehub-markdown-editor__content hr {
  border: 0;
  border-top: 1px solid var(--border);
  margin-block: 1.5rem;
}

.vitehub-markdown-editor__content table { border-collapse: collapse; margin-block: 1rem; table-layout: fixed; width: 100%; }
.vitehub-markdown-editor__content :is(th, td) {
  border: 1px solid var(--border);
  padding: 0.375rem 0.625rem;
  position: relative;
  text-align: start;
  vertical-align: top;
}
.vitehub-markdown-editor__content th { background: var(--muted); font-weight: 500; }
.vitehub-markdown-editor__content .selectedCell::after {
  background: color-mix(in oklab, var(--primary) 12%, transparent);
  content: "";
  inset: 0;
  pointer-events: none;
  position: absolute;
}
.vitehub-markdown-editor__content .column-resize-handle { background: var(--primary); bottom: 0; position: absolute; right: -1px; top: 0; width: 2px; }

.vitehub-markdown-editor__content img { border-radius: calc(var(--radius) * 1.5); display: inline-block; max-block-size: 24rem; max-width: 100%; }
.vitehub-markdown-editor__content[contenteditable="true"] img { cursor: pointer; }
.vitehub-markdown-editor__content img.ProseMirror-selectednode { outline: 2px solid var(--primary); outline-offset: 2px; }

/* The block that the handle selected gets a tint, as in Notion. */
.vitehub-markdown-editor__content .ProseMirror-selectednode:not(img) {
  background: color-mix(in oklab, var(--primary) 10%, transparent);
  border-radius: calc(var(--radius) * 1.5);
}

/* The block that the pointer is over in the page preview. */
.vitehub-markdown-editor__content [data-source-hovered] { outline: 1px dashed var(--ui-primary); outline-offset: 3px; }

/* Placeholder on the empty line with the cursor. */
.vitehub-markdown-editor__content :is(p, h1, h2, h3, h4).is-empty::before {
  color: var(--ui-text-dimmed);
  content: attr(data-placeholder);
  float: inline-start;
  height: 0;
  pointer-events: none;
}

.vitehub-markdown-editor__content[contenteditable="false"] :is(p, h1, h2, h3, h4).is-empty::before { content: none; }

/*
 * The editor parts of `@vite-hub/ui/editor` outside a `.ui-sdk` scope root. The rules give them the look that Nuxt UI's
 * editor parts had in the Console. They sit in `components`, so classes on the parts still win. The layer list repeats
 * the order of the Console styles, in case this file loads first.
 */
@layer theme, base, kit, components, utilities;

@layer components {
  /* Bubble toggles: ghost square buttons, soft while pressed. */
  .vitehub-bubble [data-slot="toggle"] {
    align-items: center;
    border-radius: calc(var(--ui-radius) * 1.5);
    color: var(--ui-text);
    display: inline-flex;
    justify-content: center;
    padding: 0.375rem;
    transition: color 150ms ease-out, background-color 150ms ease-out;
  }
  .vitehub-bubble [data-slot="toggle"]:hover,
  .vitehub-bubble [data-slot="toggle"][aria-pressed="true"] { background: var(--ui-bg-elevated); }
  .vitehub-bubble [data-slot="toggle"][aria-pressed="true"]:hover { background: color-mix(in oklab, var(--ui-bg-accented) 75%, transparent); }
  .vitehub-bubble [data-slot="toggle"]:is(:disabled, [aria-disabled="true"]) { background: transparent; cursor: not-allowed; opacity: 0.5; }
  .vitehub-bubble [data-slot="toggle-icon"] { display: inline-flex; flex-shrink: 0; font-size: 1rem; }

  @media (prefers-reduced-motion: reduce) {
    .vitehub-bubble [data-slot="toggle"] { transition: none; }
  }

  /* The keys of a toolbar tooltip, as the Console tooltips show them: one key chip, hidden on narrow screens. */
  [data-slot="tooltip-content"]:not(.ui-sdk *) > [data-slot="tooltip-shortcut"] {
    align-items: center;
    background: var(--ui-bg);
    border-radius: calc(var(--ui-radius) * 0.5);
    box-shadow: inset 0 0 0 1px var(--ui-border-accented);
    color: var(--ui-text);
    display: none;
    font-size: 0.75rem;
    font-weight: 500;
    height: 1rem;
    padding-inline: 0.25rem;
  }
  @media (min-width: 64rem) {
    [data-slot="tooltip-content"]:not(.ui-sdk *) > [data-slot="tooltip-shortcut"] { display: inline-flex; }
  }

  /* The `/` menu: no lines between groups, and the Markdown shortcut on the right of each item. */
  .vitehub-slash-menu [data-slot="trigger-menu-group"] { padding: 0.375rem; }
  .vitehub-slash-menu [data-slot="trigger-menu-separator"] { display: none; }
  .vitehub-slash-menu [data-slot="trigger-menu-item-icon"] { color: var(--ui-text-dimmed); display: inline-flex; flex-shrink: 0; font-size: 1.25rem; }
  .vitehub-slash-menu [data-highlighted] [data-slot="trigger-menu-item-icon"] { color: var(--ui-text); }
  .vitehub-slash-menu [data-slot="editor-suggestion-text"] {
    align-items: center;
    display: flex;
    flex: 1;
    gap: 0.75rem;
    justify-content: space-between;
    min-width: 0;
  }
  .vitehub-slash-menu [data-slot="editor-suggestion-label"] { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .vitehub-slash-menu [data-slot="editor-suggestion-description"] {
    color: var(--ui-text-dimmed);
    min-width: 0;
    max-width: 60%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.75rem;
  }

  /* Screen readers hear the count of matches from the status. It takes no room. */
  .vh-editor-suggestion-menu__status {
    block-size: 1px;
    clip-path: inset(50%);
    inline-size: 1px;
    overflow: hidden;
    position: absolute;
    white-space: nowrap;
  }

  /* The block handle follows the pointer at once, so the motion layer's slide does not show. */
  .vitehub-block-handle { translate: none !important; }
}
</style>
