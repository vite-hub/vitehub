<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Progress } from "@vite-hub/ui";
import { useEventListener } from "@vueuse/core";
import { computed, ref, shallowRef, useTemplateRef, watch } from "vue";

import { useConsoleMediaPicker } from "../client/media";
import { consoleFocalCropPosition, consoleMediaAccepts } from "../client/media-library";
import { useConsoleToast } from "../client/toast";

import type { ConsoleMediaDetails, ConsoleMediaItem, ConsoleMediaReference } from "../client/media";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";

const props = defineProps<{
  accept?: readonly string[];
  disabled?: boolean;
  inputId: string;
  kind: "file" | "image";
  label: string;
  store?: string;
}>();

const model = defineModel<unknown>();
const picker = useConsoleMediaPicker();
const toast = useConsoleToast();

function record(value: unknown): Record<string, unknown> {
  return value instanceof Object && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

const reference = computed<ConsoleMediaReference | undefined>(() => {
  const value = record(model.value);
  if (String(value.pathname) !== value.pathname || !value.pathname) return undefined;
  const result: ConsoleMediaReference = { pathname: value.pathname };
  if (String(value.contentType) === value.contentType) result.contentType = value.contentType;
  if (Number.isFinite(value.size)) result.size = Number(value.size);
  return result;
});
const name = computed(() => reference.value?.pathname.slice(reference.value.pathname.lastIndexOf("/") + 1) ?? "");
const details = shallowRef<ConsoleMediaDetails>();
const missing = ref(false);
const alt = ref("");
const altSaved = ref("");
const choosing = ref(false);

watch(() => reference.value?.pathname, async (pathname) => {
  details.value = undefined;
  missing.value = false;
  alt.value = "";
  altSaved.value = "";
  if (!pathname || !picker?.describe || !reference.value) return;
  try {
    const found = await picker.describe(reference.value);
    if (pathname !== reference.value?.pathname) return;
    details.value = found;
    missing.value = !found;
    alt.value = found?.alt ?? "";
    altSaved.value = alt.value;
  }
  catch {
    // A preview that fails to load leaves the name and the actions.
  }
}, { immediate: true });

const accepted = computed(() => props.accept ?? (props.kind === "image" ? ["image/*"] : undefined));
const dragging = ref(false);
const progress = ref(0);
const uploading = ref("");
const refusal = ref("");
const field = useTemplateRef<HTMLElement>("field");
let removed = false;

function remove(): void {
  removed = true;
  model.value = undefined;
}

function apply(items: ConsoleMediaItem[]): void {
  const picked = items[0]?.reference;
  if (!picked) return;
  const value: Record<string, unknown> = { pathname: picked.pathname };
  if (picked.contentType) value.contentType = picked.contentType;
  if (picked.size !== undefined) value.size = picked.size;
  model.value = value;
}

async function choose(): Promise<void> {
  if (!picker || props.disabled) return;
  refusal.value = "";
  choosing.value = true;
  try {
    apply(await picker.pick({ accept: accepted.value, files: [], kind: props.kind, multiple: false, store: props.store }));
  }
  finally {
    choosing.value = false;
  }
}

async function upload(files: readonly File[]): Promise<void> {
  const file = files[0];
  if (!picker || props.disabled || choosing.value || !file) return;
  if (!consoleMediaAccepts(accepted.value, file.type)) {
    refusal.value = props.accept?.length
      ? `${file.name} is not a file type this field accepts. Choose a file of type ${props.accept.join(", ")}.`
      : `${file.name} is not an image. Choose an image file.`;
    return;
  }
  const previous = model.value;
  removed = false;
  refusal.value = "";
  progress.value = 0;
  uploading.value = file.name;
  choosing.value = true;
  try {
    const items = await picker.pick({ accept: accepted.value, files: [file], kind: props.kind, multiple: false, onProgress: value => (progress.value = value), store: props.store });
    if (!removed && model.value === previous) apply(items);
  }
  finally {
    choosing.value = false;
    uploading.value = "";
  }
}

function carriesFiles(event: DragEvent): boolean {
  return !props.disabled && Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function dragOver(event: DragEvent): void {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  dragging.value = true;
}

function dragLeave(event: DragEvent): void {
  if (!(event.currentTarget instanceof Node && event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) dragging.value = false;
}

function drop(event: DragEvent): void {
  dragging.value = false;
  if (!carriesFiles(event)) return;
  event.preventDefault();
  void upload(Array.from(event.dataTransfer?.files ?? []));
}

function paste(event: ClipboardEvent): void {
  const focused = field.value?.ownerDocument.activeElement;
  if (!focused || focused.id !== props.inputId || !field.value?.contains(focused) || props.disabled || choosing.value || event.defaultPrevented) return;
  const files = Array.from(event.clipboardData?.files ?? []);
  if (!files.length) return;
  event.preventDefault();
  void upload(files);
}

useEventListener(() => field.value?.ownerDocument, "paste", paste, { capture: true });

async function saveAlt(): Promise<void> {
  const text = alt.value.trim();
  if (!reference.value || !picker?.updateAlt || text === altSaved.value) return;
  try {
    await picker.updateAlt(reference.value, text);
    altSaved.value = text;
  }
  catch {
    toast.error("Couldn't save the alt text. Try again.");
  }
}

const meta = computed(() => {
  if (missing.value) return "Missing from the library";
  if (details.value?.width && details.value.height) return `${details.value.width} × ${details.value.height}`;
  return reference.value?.contentType ?? "";
});
</script>

<template>
  <div v-if="!picker" class="flex h-8 min-w-0 items-center gap-2 px-2.5 text-base md:text-sm">
    <span v-if="reference" class="truncate font-mono text-xs text-highlighted">{{ reference.pathname }}</span>
    <span v-else class="text-dimmed">Empty</span>
    <span v-if="reference?.contentType" class="truncate text-xs text-dimmed">{{ reference.contentType }}</span>
  </div>
  <div
    v-else
    ref="field"
    class="vitehub-media-field relative grid gap-1"
    :data-dragging="dragging || undefined"
    @dragenter="dragOver"
    @dragover="dragOver"
    @dragleave="dragLeave"
    @drop="drop"
  >
    <Button
      v-if="!reference"
      class="w-full text-dimmed"
      :id="inputId"
      data-variant="ghost"
      data-size="sm"
      :disabled="disabled || choosing"
      :aria-busy="choosing || undefined"
      @click="choose"
    >
      <Icon v-if="choosing" name="i-lucide-loader-circle" data-slot="spinner" />
      <Icon v-else :name="kind === 'image' ? 'i-lucide-image-plus' : 'i-lucide-paperclip'" data-slot="leadingIcon" />
      <span data-slot="label">{{ uploading ? `Uploading ${uploading} ${Math.round(progress * 100)}%` : disabled ? 'Empty' : dragging ? 'Drop to upload' : kind === 'image' ? 'Choose, drop or paste an image…' : 'Choose, drop or paste a file…' }}</span>
    </Button>
    <div v-else class="grid gap-1 py-1">
      <div class="group flex min-w-0 items-center gap-2.5 rounded-md px-2.5 py-1 hover:bg-elevated/50">
        <span class="vitehub-media-field__thumb" :style="{ '--thumb-color': details?.color }">
          <img v-if="details?.thumbnail && kind === 'image'" :src="details.thumbnail" :alt class="vitehub-media-field__image size-full object-cover" :style="{ '--focal': consoleFocalCropPosition(details.focal, details, 1) }">
          <Icon v-else :name="missing ? 'i-lucide-triangle-alert' : kind === 'image' ? 'i-lucide-image' : 'i-lucide-file'" class="size-4" :class="missing ? 'text-warning' : 'text-dimmed'" aria-hidden="true" />
        </span>
        <span class="grid min-w-0 flex-1">
          <span class="truncate text-sm text-highlighted" :title="reference.pathname">{{ name }}</span>
          <span class="truncate text-xs tabular-nums" :class="missing ? 'text-warning' : 'text-dimmed'">{{ meta }}</span>
        </span>
        <span v-if="!disabled" class="flex shrink-0 gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
          <Button :id="inputId" data-variant="outline" data-size="xs" :disabled="choosing" :aria-busy="choosing || undefined" @click="choose"><Icon v-if="choosing" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Replace</span></Button>
          <Button :aria-label="`Remove ${label.toLowerCase()}`" data-variant="ghost" data-size="xs" data-square @click="remove"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
        </span>
      </div>
      <ConsoleInput
        v-if="kind === 'image' && picker.updateAlt && !missing"
        v-model="alt"
        class="w-full"
        :disabled="disabled"
        placeholder="Alt text"
        :aria-label="`${label} alt text`"
        @blur="saveAlt"
        @keydown.enter.prevent="saveAlt"
      />
    </div>
    <Progress v-if="uploading" class="mx-2.5" :value="progress" label="Upload progress" />
    <p v-if="refusal" class="px-2.5 text-xs text-warning" role="status">{{ refusal }}</p>
  </div>
</template>

<style>
.vitehub-media-field__thumb {
  align-items: center;
  background: var(--thumb-color, var(--muted));
  border-radius: calc(var(--radius) * 1.5);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--foreground) 6%, transparent);
  display: inline-flex;
  flex-shrink: 0;
  height: 2.5rem;
  justify-content: center;
  overflow: hidden;
  width: 2.5rem;
}

.vitehub-media-field__image {
  object-position: var(--focal);
}

.vitehub-media-field[data-dragging] {
  border-radius: var(--radius);
  box-shadow: 0 0 0 2px var(--ring);
}
</style>
