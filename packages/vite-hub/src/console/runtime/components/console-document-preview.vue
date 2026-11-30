<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

import {
  consolePreviewAddress,
  consolePreviewError,
  consolePreviewField,
  consolePreviewFormAction,
  consolePreviewFormValue,
  consolePreviewMobileWidth,
  consolePreviewPublishedUrl,
} from "../client/preview";
import { consoleErrorMessage } from "../client/documents";

import type { ConsoleDocumentPreview, ConsoleDocumentsClient } from "../client/documents";
import type { ConsolePreviewDocument, ConsolePreviewView, ConsolePreviewViewport } from "../client/preview";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleBadge from "./console-badge.vue";
import ConsoleTabs from "./console-tabs.vue";

/**
 * The side browser of the document editor, with its own toolbar. The draft view posts the document on screen to the
 * page URL with a signed token, so the site renders it with its own routes and nothing is saved. The published view
 * loads the page with `?vitehub-content-published`, so it shows what guests see even when this browser has a whole-site
 * preview cookie, which stays as it is. Each render loads into a new frame and replaces the old one when it is ready, so
 * the page does not flash and the Console history does not grow.
 *
 * Elements that `contentField()` marks select their field in the editor. Text fields of this document become editable
 * in place in the draft view.
 */
const props = defineProps<{
  client: ConsoleDocumentsClient;
  collection: { name: string, kind: "documents" | "singleton" };
  documentId: string;
  /** The page of the document on this origin. */
  url: URL;
  /** The document on screen for the draft view. */
  document: ConsolePreviewDocument;
  /** Fields that can change in place: top-level text fields. Empty when this tab cannot edit. */
  textFields: readonly string[];
  /** The edits on screen are local to this tab. */
  local: boolean;
  /** The field focused in the editor, outlined in the page. */
  highlight?: string;
  /** Increments to load the page again, such as after a publish. */
  reloads: number;
  /** On a small screen the preview covers the editor and offers a way back. */
  overlay: boolean;
}>();

const view = defineModel<ConsolePreviewView>("view", { required: true });
const viewport = defineModel<ConsolePreviewViewport>("viewport", { required: true });
const emit = defineEmits<{ close: [], edit: [field: string, value: string], select: [field: string] }>();

interface Frame {
  key: number;
  name: string;
  src?: string;
}

/** How long the document must stay the same before the draft view renders it again. */
const renderDelay = 350;
const frames = ref<Frame[]>([]);
const shown = ref<number>();
const address = ref(props.url.pathname);
const failure = ref<string>();
const loading = ref(false);
const frameStack = ref<HTMLElement>();
let frameCount = 0;
/** Counts renders. A render that waited on the token stops when a newer render, or unmount, started meanwhile. */
let generation = 0;
let renderTimer: ReturnType<typeof setTimeout> | undefined;
let token: { document: string, value: ConsoleDocumentPreview } | undefined;
/** The element edited in place. The page does not render again until it loses focus. */
let editing: HTMLElement | undefined;
let renderPending = false;

const frameName = (key: number) => `vitehub-preview-${props.collection.name}-${key}`.replace(/[^\w-]/g, "-");
const draft = computed(() => view.value === "draft");
const label = computed(() => (view.value === "published" ? "Published" : props.local ? "Local draft" : "Draft"));

async function freshToken(): Promise<ConsoleDocumentPreview> {
  // A token signs one document. Ask again a minute before it expires.
  const document = JSON.stringify([props.collection.name, props.documentId]);
  if (token?.document === document && Date.parse(token.value.expiresAt) - Date.now() > 60_000) return token.value;
  const value = await props.client.preview(props.collection.name, props.documentId);
  token = { document, value };
  return value;
}

/** Loads the page into a new frame. The shown frame stays until the new one loads. */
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
  // Keep the shown frame and the newest one. Older frames that did not load yet are dropped.
  frames.value = [...frames.value.filter(frame => frame.key === shown.value), form ? { key, name } : { key, name, src: consolePreviewPublishedUrl(props.url) }];
  if (!form) return;
  await nextTick();
  // A form whose frame is gone would open a new window, so a newer render or unmount stops it here.
  if (run !== generation || !frameStack.value?.querySelector(`iframe[name="${name}"]`)) return;
  // A form POST into a new frame replaces its first blank page, so it adds no history entry.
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

/** The document of a frame, only while it shows a page of this origin. */
function frameDocument(frame: HTMLIFrameElement): Document | undefined {
  try {
    const location = frame.contentWindow?.location;
    if (!location || location.origin !== window.location.origin) return;
    return frame.contentDocument ?? undefined;
  }
  catch {
    // A page on another origin cannot be read.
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
  // A new frame first loads its blank page, before the form or the source.
  if (href === "about:blank") return;
  if (frame.key !== frameCount) {
    // A newer render started; this frame stays hidden and goes away with it.
    return;
  }
  const previous = frameStack.value?.querySelector<HTMLIFrameElement>(`iframe[name="${frameName(shown.value ?? -1)}"]`);
  const scroll = previous ? frameDocument(previous)?.defaultView?.scrollY : undefined;
  shown.value = frame.key;
  loading.value = false;
  frames.value = frames.value.filter(entry => entry.key === frame.key);
  const page = frameDocument(element);
  if (!page) {
    address.value = "";
    return;
  }
  address.value = consolePreviewAddress(page.location);
  // The site could not show the document, so the frame would show its error page under the Draft label.
  const error = draft.value ? consolePreviewError(page) : undefined;
  if (error) {
    failure.value = error;
    return;
  }
  if (scroll) page.defaultView?.scrollTo(0, scroll);
  instrument(page);
}

const highlightAttribute = "data-vitehub-preview-highlight";

/** Outlines the fields of this document, and makes clicks on them select or edit their field. */
function instrument(page: Document): void {
  const style = page.createElement("style");
  // The page has none of the Console tokens, so the marks take the Console's focus color by value. The marked field
  // is the one that has focus in the editor.
  const mark = getComputedStyle(document.documentElement).getPropertyValue("--vh-focus").trim() || "Highlight";
  style.textContent = `
    :root { --vitehub-preview-mark: ${mark}; }
    [data-content-field] { cursor: ${draft.value ? "pointer" : "default"}; }
    ${draft.value ? `[data-content-field]:hover { outline: 1px dashed color-mix(in oklab, var(--vitehub-preview-mark) 70%, transparent); outline-offset: 3px; }` : ""}
    [${highlightAttribute}] { outline: 2px solid var(--vitehub-preview-mark) !important; outline-offset: 3px; }
    [contenteditable] { outline: 2px solid var(--vitehub-preview-mark) !important; outline-offset: 3px; cursor: text; }
  `;
  page.head.append(style);
  page.addEventListener("click", event => onPageClick(page, event), true);
  applyHighlight(page);
}

/** An element of the page. Its elements belong to the frame's window, so `instanceof Element` of the Console fails. */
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
  // The draft view previews this document only: links would leave it for a page without the draft.
  const link = pageElement(page, event.target)?.closest("a[href]");
  if (draft.value && (link || target)) event.preventDefault();
  if (!target || !draft.value || target.element === editing) return;
  event.stopPropagation();
  emit("select", target.field);
  if (!target.nested && props.textFields.includes(target.field)) startEditing(page, target.element, target.field);
}

/** Edits a text field in the page. Enter or leaving the element ends the edit; Escape puts the text back. */
function startEditing(page: Document, element: HTMLElement, field: string): void {
  const original = element.textContent ?? "";
  // The element may format its field, such as "Category: News"; edit the raw value and keep the display for Escape.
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
  for (const element of page.querySelectorAll(`[${highlightAttribute}]`)) element.removeAttribute(highlightAttribute);
  if (!props.highlight) return;
  let first: Element | undefined;
  for (const element of page.querySelectorAll("[data-content-field]")) {
    if (consolePreviewField(element.getAttribute("data-content-field"), props.collection, props.documentId)?.field !== props.highlight) continue;
    element.setAttribute(highlightAttribute, "");
    first ??= element;
  }
  first?.scrollIntoView({ block: "nearest" });
}

/** Opens the page in a new tab: the draft view posts the same form there. */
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
// Icon tabs: the name is read out but not shown, so the leading slot draws the icon with a hidden name.
const viewportItems = [{ name: "Desktop", icon: "i-lucide-monitor", value: "desktop" }, { name: "Mobile", icon: "i-lucide-smartphone", value: "mobile" }];
const viewTab = computed({
  get: () => view.value,
  set: (next: string | number) => (view.value = next === "published" ? "published" : "draft"),
});
const viewportTab = computed({
  get: () => viewport.value,
  set: (next: string | number) => (viewport.value = next === "mobile" ? "mobile" : "desktop"),
});

// Each source compares by value: a save gives the editor a new URL object for the same page, which renders nothing.
watch([view, () => props.url.href, () => props.reloads], () => void render(), { immediate: true });
watch(() => JSON.stringify(props.document), () => {
  if (draft.value) scheduleRender();
});
watch(() => props.highlight, () => applyHighlight());
onBeforeUnmount(() => {
  generation++;
  clearTimeout(renderTimer);
});
</script>

<template>
  <section class="flex min-h-0 min-w-0 flex-col bg-default" aria-label="Page preview">
    <div class="flex h-11 shrink-0 items-center gap-1.5 border-b border-default px-2 sm:px-3">
      <Button v-if="overlay" data-variant="ghost" data-size="sm" @click="emit('close')"><Icon name="i-lucide-arrow-left" data-slot="leadingIcon" /><span data-slot="label">Editor</span></Button>
      <ConsoleTooltip text="Reload">
        <Button aria-label="Reload the preview" data-variant="ghost" data-size="sm" data-square :disabled="loading" :aria-busy="loading || undefined" @click="render"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-rotate-cw" data-slot="leadingIcon" /></Button>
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
      <!-- The tabs rest on the bar's bottom border, so the tab line and the border are one line. -->
      <ConsoleTabs v-model="viewTab" :items="viewItems" class="self-end" aria-label="Preview" />
      <ConsoleTabs v-model="viewportTab" :items="viewportItems" class="self-end max-sm:hidden" aria-label="Viewport">
        <template #leading="{ item }">
          <Icon :name="item.icon" class="size-4" aria-hidden="true" />
          <span class="sr-only">{{ item.name }}</span>
        </template>
      </ConsoleTabs>
      <ConsoleTooltip text="Open in a new tab">
        <Button aria-label="Open the preview in a new tab" data-variant="ghost" data-size="sm" data-square @click="openInTab"><Icon name="i-lucide-external-link" data-slot="leadingIcon" /></Button>
      </ConsoleTooltip>
      <ConsoleTooltip v-if="!overlay" text="Close the preview">
        <Button aria-label="Close the preview" data-variant="ghost" data-size="sm" data-square @click="emit('close')"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
      </ConsoleTooltip>
    </div>
    <div class="relative min-h-0 flex-1 overflow-auto" :class="viewport === 'mobile' ? 'bg-elevated px-4 py-5' : ''">
      <div v-if="failure" class="grid justify-items-start gap-3 p-6" role="alert">
        <p class="text-sm text-muted">{{ failure }}</p>
        <Button data-variant="outline" data-size="sm" @click="render"><span data-slot="label">Retry</span></Button>
      </div>
      <!-- The site's own page shows on the browser's default light canvas, whatever the Console theme. -->
      <div
        v-else
        ref="frameStack"
        class="relative mx-auto h-full bg-[Canvas] scheme-light"
        :class="viewport === 'mobile' ? 'overflow-hidden rounded-xl ring-1 ring-default' : 'w-full'"
        :style="viewport === 'mobile' ? { width: `${consolePreviewMobileWidth}px`, maxWidth: '100%' } : undefined"
      >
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
    </div>
  </section>
</template>
