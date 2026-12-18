<script setup lang="ts">
import { DeviceFrame } from "@vite-hub/ui";
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

import {
  consolePreviewAddress,
  consolePreviewError,
  consolePreviewField,
  consolePreviewFormAction,
  consolePreviewFormValue,
  consolePreviewPublishedUrl,
} from "../client/preview";
import { consoleErrorMessage } from "../client/documents";

import type { ConsoleDocumentPreview, ConsoleDocumentsClient } from "../client/documents";
import type { ConsolePreviewDocument, ConsolePreviewView, ConsolePreviewViewport } from "../client/preview";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleBadge from "./console-badge.vue";
import ConsoleTabs from "./console-tabs.vue";

const props = defineProps<{
  client: ConsoleDocumentsClient;
  collection: { name: string, kind: "documents" | "singleton" };
  documentId: string;
  url: URL;
  document: ConsolePreviewDocument;
  textFields: readonly string[];
  local: boolean;
  highlight?: string;
  block?: string[];
  reloads: number;
  overlay: boolean;
  embedded?: boolean;
}>();

const view = defineModel<ConsolePreviewView>("view", { required: true });
const viewport = defineModel<ConsolePreviewViewport>("viewport", { required: true });
const emit = defineEmits<{ close: [], edit: [field: string, value: string], select: [field: string] }>();

interface Frame {
  key: number;
  name: string;
  src?: string;
}

const renderDelay = 350;
const loadTimeout = 20_000;
const frames = ref<Frame[]>([]);
const shown = ref<number>();
const address = ref(props.url.pathname);
const failure = ref<string>();
const loading = ref(false);
const frameStack = ref<HTMLElement>();
let frameCount = 0;
let generation = 0;
let renderTimer: ReturnType<typeof setTimeout> | undefined;
let loadTimer: ReturnType<typeof setTimeout> | undefined;
let token: { document: string, value: ConsoleDocumentPreview } | undefined;
let editing: HTMLElement | undefined;
let renderPending = false;

const frameName = (key: number) => `vitehub-preview-${props.collection.name}-${key}`.replace(/[^\w-]/g, "-");
const draft = computed(() => view.value === "draft");
const label = computed(() => (view.value === "published" ? "Published" : props.local ? "Local draft" : "Draft"));

async function freshToken(): Promise<ConsoleDocumentPreview> {
  const document = JSON.stringify([props.collection.name, props.documentId]);
  if (token?.document === document && Date.parse(token.value.expiresAt) - Date.now() > 60_000) return token.value;
  const value = await props.client.preview(props.collection.name, props.documentId);
  token = { document, value };
  return value;
}

async function render(): Promise<void> {
  clearTimeout(renderTimer);
  if (editing) {
    renderPending = true;
    return;
  }
  renderPending = false;
  const run = ++generation;
  failure.value = undefined;
  loading.value = true;
  let form: { action: string, field: string, value: string } | undefined;
  if (draft.value) {
    try {
      const current = await freshToken();
      if (run !== generation) return;
      form = { action: consolePreviewFormAction(props.url, current.parameter), field: current.parameter, value: consolePreviewFormValue(current.token, props.document) };
    }
    catch (error) {
      if (run !== generation) return;
      loading.value = false;
      failure.value = consoleErrorMessage(error, "The Console could not open the preview.");
      return;
    }
  }
  const key = ++frameCount;
  const name = frameName(key);
  clearTimeout(loadTimer);
  if (props.url.origin !== window.location.origin) {
    loadTimer = setTimeout(() => {
      if (run !== generation) return;
      loading.value = false;
      failure.value = "The page did not load in the preview. The site may not allow this Console to show it. Open it in a new tab instead.";
    }, loadTimeout);
  }
  frames.value = [...frames.value.filter(frame => frame.key === shown.value), form ? { key, name } : { key, name, src: consolePreviewPublishedUrl(props.url) }];
  if (!form) return;
  await nextTick();
  if (run !== generation || !frameStack.value?.querySelector(`iframe[name="${name}"]`)) return;
  const element = document.createElement("form");
  element.method = "post";
  element.action = form.action;
  element.target = name;
  element.hidden = true;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = form.field;
  input.value = form.value;
  element.append(input);
  document.body.append(element);
  element.submit();
  element.remove();
}

function scheduleRender(): void {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => void render(), renderDelay);
}

function frameDocument(frame: HTMLIFrameElement): Document | undefined {
  try {
    const location = frame.contentWindow?.location;
    if (!location || location.origin !== window.location.origin) return;
    return frame.contentDocument ?? undefined;
  }
  catch {
    return undefined;
  }
}

function onFrameLoad(frame: Frame, event: Event): void {
  const element = event.target;
  if (!(element instanceof HTMLIFrameElement)) return;
  let href: string | undefined;
  try {
    href = element.contentWindow?.location.href;
  }
  catch {
    // A page on another origin, such as after a link in the published view.
  }
  if (href === "about:blank") return;
  if (frame.key !== frameCount) {
    return;
  }
  const previous = frameStack.value?.querySelector<HTMLIFrameElement>(`iframe[name="${frameName(shown.value ?? -1)}"]`);
  const scroll = previous ? frameDocument(previous)?.defaultView?.scrollY : undefined;
  clearTimeout(loadTimer);
  shown.value = frame.key;
  loading.value = false;
  frames.value = frames.value.filter(entry => entry.key === frame.key);
  const page = frameDocument(element);
  if (!page) {
    address.value = "";
    return;
  }
  address.value = consolePreviewAddress(page.location);
  const error = draft.value ? consolePreviewError(page) : undefined;
  if (error) {
    failure.value = error;
    return;
  }
  if (scroll) page.defaultView?.scrollTo(0, scroll);
  instrument(page);
}

const overlays = new WeakMap<Document, ReturnType<typeof previewOverlay>>();

function previewOverlay(page: Document) {
  const view = page.defaultView!;
  const color = getComputedStyle(document.documentElement).getPropertyValue("--vh-focus").trim() || "Highlight";
  const layer = page.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:2147483500";
  const root = layer.attachShadow({ mode: "open" });
  page.documentElement.append(layer);
  const marks = new Map<HTMLElement, Element>();
  function place(box: HTMLElement, element: Element) {
    const rect = element.getBoundingClientRect();
    box.hidden = !rect.width || !rect.height;
    Object.assign(box.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  }
  function refresh() {
    for (const [box, element] of marks) place(box, element);
  }
  page.addEventListener("scroll", refresh, true);
  view.addEventListener("resize", refresh);
  page.addEventListener("input", refresh);
  function mark(element: Element, dashed = false) {
    const box = page.createElement("div");
    box.style.cssText = `position:absolute;outline:${dashed ? "1px dashed" : "2px solid"} ${color};outline-offset:3px;border-radius:4px`;
    marks.set(box, element);
    root.append(box);
    place(box, element);
    return box;
  }
  function remove(box: HTMLElement) {
    marks.delete(box);
    box.remove();
  }
  let hover: HTMLElement | undefined;
  const selected: HTMLElement[] = [];
  return {
    hover(element?: Element) {
      if (hover) remove(hover);
      hover = element && mark(element, true);
    },
    select(elements: Element[]) {
      selected.splice(0).forEach(remove);
      for (const element of elements) selected.push(mark(element));
    },
    flash(element: Element) {
      const box = mark(element);
      box.animate([{ opacity: 1, offset: 0.72 }, { opacity: 0 }], 2100).onfinish = () => remove(box);
    },
  };
}

function instrument(page: Document): void {
  if (!draft.value) return;
  const overlay = previewOverlay(page);
  overlays.set(page, overlay);
  page.addEventListener("pointerover", event => overlay.hover(fieldElement(page, event.target)?.element));
  page.addEventListener("pointerout", () => overlay.hover());
  page.addEventListener("click", event => onPageClick(page, event), true);
  applyHighlight(page);
  revealBlock(page);
}

function pageElement(page: Document, target: EventTarget | null): Element | undefined {
  const PageElement = page.defaultView?.Element;
  return PageElement && target instanceof PageElement ? target : undefined;
}

function fieldElement(page: Document, target: EventTarget | null): { element: HTMLElement, field: string, nested: boolean } | undefined {
  const element = pageElement(page, target)?.closest<HTMLElement>("[data-content-field]");
  if (!element) return;
  const match = consolePreviewField(element.getAttribute("data-content-field"), props.collection, props.documentId);
  return match ? { element, ...match } : undefined;
}

function onPageClick(page: Document, event: MouseEvent): void {
  const target = fieldElement(page, event.target);
  const link = pageElement(page, event.target)?.closest("a[href]");
  if (draft.value && (link || target)) event.preventDefault();
  if (!target || !draft.value || target.element === editing) return;
  event.stopPropagation();
  emit("select", target.field);
  if (!target.nested && props.textFields.includes(target.field)) startEditing(page, target.element, target.field);
}

function startEditing(page: Document, element: HTMLElement, field: string): void {
  const original = element.textContent ?? "";
  const stored = props.document.data[field];
  const value = String(stored) === stored ? stored : original;
  editing = element;
  element.textContent = value;
  element.setAttribute("contenteditable", "plaintext-only");
  element.setAttribute("aria-label", `Edit ${field}`);
  element.focus();
  const selection = page.getSelection();
  selection?.selectAllChildren(element);
  selection?.collapseToEnd();
  const onInput = () => emit("edit", field, (element.textContent ?? "").replace(/\s*\n\s*/g, " "));
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      element.blur();
    }
    if (event.key === "Escape") {
      element.textContent = original;
      emit("edit", field, value);
      element.blur();
    }
  };
  const onBlur = () => {
    if (element.textContent === value) element.textContent = original;
    element.removeEventListener("input", onInput);
    element.removeEventListener("keydown", onKeydown);
    element.removeAttribute("contenteditable");
    element.removeAttribute("aria-label");
    editing = undefined;
    if (renderPending) scheduleRender();
  };
  element.addEventListener("input", onInput);
  element.addEventListener("keydown", onKeydown);
  element.addEventListener("blur", onBlur, { once: true });
}

function shownDocument(): Document | undefined {
  const frame = frameStack.value?.querySelector<HTMLIFrameElement>(`iframe[name="${frameName(shown.value ?? -1)}"]`);
  return frame ? frameDocument(frame) : undefined;
}

function applyHighlight(page = shownDocument()): void {
  if (!page) return;
  const elements = props.highlight ? Array.from(page.querySelectorAll("[data-content-field]")).filter(element =>
    consolePreviewField(element.getAttribute("data-content-field"), props.collection, props.documentId)?.field === props.highlight) : [];
  overlays.get(page)?.select(elements);
  elements[0]?.scrollIntoView({ block: "nearest" });
}

let revealed: string[] | undefined;
function revealBlock(page = shownDocument()): void {
  if (!page || !props.block || props.block === revealed || !draft.value) return;
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  const candidates = Array.from(page.querySelectorAll<HTMLElement>("[data-content-field]")).filter(item => item.getClientRects().length);
  for (const text of props.block) {
    const target = candidates.find(item => normalize(item.textContent) === normalize(text));
    if (!target) continue;
    revealed = props.block;
    target.scrollIntoView({ block: "center" });
    overlays.get(page)?.flash(target);
    return;
  }
}

async function openInTab(): Promise<void> {
  if (!draft.value) {
    window.open(consolePreviewPublishedUrl(props.url), "_blank", "noopener");
    return;
  }
  try {
    const current = await freshToken();
    const element = document.createElement("form");
    element.method = "post";
    element.action = consolePreviewFormAction(props.url, current.parameter);
    element.target = "_blank";
    element.rel = "noopener";
    element.hidden = true;
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = current.parameter;
    input.value = consolePreviewFormValue(current.token, props.document);
    element.append(input);
    document.body.append(element);
    element.submit();
    element.remove();
  }
  catch (error) {
    failure.value = consoleErrorMessage(error, "The Console could not open the preview.");
  }
}

const viewItems = [{ label: "Draft", value: "draft" }, { label: "Published", value: "published" }];
const viewportItems = [{ name: "Desktop", icon: "i-lucide-monitor", value: "desktop" }, { name: "Mobile", icon: "i-lucide-smartphone", value: "mobile" }];
const viewTab = computed({
  get: () => view.value,
  set: (next: string | number) => (view.value = next === "published" ? "published" : "draft"),
});
const viewportTab = computed({
  get: () => viewport.value,
  set: (next: string | number) => (viewport.value = next === "mobile" ? "mobile" : "desktop"),
});

watch([view, () => props.url.href, () => props.reloads], () => void render(), { immediate: true });
watch(() => JSON.stringify(props.document), () => {
  if (draft.value) scheduleRender();
});
watch(() => props.block, () => revealBlock(), { flush: "post" });
watch(() => props.highlight, () => applyHighlight());
onBeforeUnmount(() => {
  generation++;
  clearTimeout(renderTimer);
  clearTimeout(loadTimer);
});
</script>

<template>
  <section class="@container flex min-h-0 min-w-0 flex-col bg-default" aria-label="Page preview">
    <div class="flex h-11 shrink-0 items-center gap-1.5 border-b border-default px-2 sm:px-3 @max-lg:h-auto @max-lg:flex-wrap @max-lg:gap-y-2 @max-lg:py-1.5">
      <Button v-if="overlay && !embedded" data-variant="ghost" data-size="sm" @click="emit('close')"><Icon name="i-lucide-arrow-left" data-slot="leadingIcon" /><span data-slot="label">Editor</span></Button>
      <ConsoleTooltip text="Reload">
        <Button aria-label="Reload the preview" data-variant="ghost" data-size="xs" data-square :disabled="loading" :aria-busy="loading || undefined" @click="render"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-rotate-cw" data-slot="leadingIcon" /></Button>
      </ConsoleTooltip>
      <div class="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md bg-elevated px-2.5">
        <Icon :name="view === 'published' ? 'i-lucide-globe' : 'i-lucide-eye'" class="size-3.5 shrink-0 text-dimmed" aria-hidden="true" />
        <span class="truncate font-mono text-xs text-muted" :title="address">{{ address || url.pathname }}</span>
        <ConsoleBadge
          class="ms-auto shrink-0"
          size="sm"
          :color="view === 'published' ? 'success' : local ? 'warning' : 'info'"
          :label="label"
          role="status"
        />
      </div>
      <div class="flex gap-2 @max-lg:order-last @max-lg:basis-full @max-lg:justify-center">
        <ConsoleTabs v-model="viewTab" segmented size="xs" :items="viewItems" class="self-end" aria-label="Preview" />
        <ConsoleTabs v-model="viewportTab" segmented size="xs" :items="viewportItems" class="self-end max-sm:hidden" aria-label="Viewport">
          <template #leading="{ item }">
            <Icon :name="item.icon" class="size-4" aria-hidden="true" />
            <span class="sr-only">{{ item.name }}</span>
          </template>
        </ConsoleTabs>
      </div>
      <ConsoleTooltip text="Open in a new tab">
        <Button aria-label="Open the preview in a new tab" data-variant="ghost" data-size="xs" data-square @click="openInTab"><Icon name="i-lucide-external-link" data-slot="leadingIcon" /></Button>
      </ConsoleTooltip>
      <ConsoleTooltip v-if="!overlay && !embedded" text="Close the preview">
        <Button aria-label="Close the preview" data-variant="ghost" data-size="xs" data-square @click="emit('close')"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
      </ConsoleTooltip>
    </div>
    <div v-if="failure" class="grid justify-items-start gap-3 p-6" role="alert">
      <p class="text-sm text-muted">{{ failure }}</p>
      <Button data-variant="outline" data-size="sm" @click="render"><span data-slot="label">Retry</span></Button>
    </div>
    <DeviceFrame v-else :disabled="viewport !== 'mobile'" :default-value="{ on: true }">
      <template #toolbar />
      <div ref="frameStack" class="vitehub-preview-stack relative size-full scheme-light">
        <iframe
          v-for="frame in frames"
          :key="frame.key"
          :name="frameName(frame.key)"
          :src="frame.src"
          :title="`${label} preview of ${address || url.pathname}`"
          referrerpolicy="same-origin"
          class="absolute inset-0 size-full border-0"
          :class="frame.key === shown ? '' : 'invisible'"
          :aria-hidden="frame.key === shown ? undefined : 'true'"
          :tabindex="frame.key === shown ? undefined : -1"
          @load="onFrameLoad(frame, $event)"
        />
      </div>
    </DeviceFrame>
  </section>
</template>

<style>
.vitehub-preview-stack {
  background: Canvas;
}
</style>
