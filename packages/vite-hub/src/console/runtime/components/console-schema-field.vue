<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { useConsoleMediaPicker } from "../client/media";
import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputIncrement } from "@ui-sdk/vue/number-input";
import { TagsInput, TagsInputInput, TagsInputItem, TagsInputItemDelete, TagsInputItemText } from "@vite-hub/kit/tags-input";
import { computed, defineAsyncComponent, ref, watch } from "vue";

import { consoleEnumControl, consoleOwn, consoleEnumListValue, consoleFieldValueIssue, consoleHexColor, consoleLabelInSentence, consoleTextInputAttributes, consoleValueParts, consoleValueSummary } from "../client/schema-form";
import ConsoleMediaField from "./console-media-field.vue";
import ConsolePropertyRow from "./console-property-row.vue";
import ConsoleReferenceField from "./console-reference-field.vue";
import ConsoleSchemaList from "./console-schema-list.vue";
import Icon from "./console-icon.vue";
import ConsoleCheckbox from "./console-checkbox.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleRadioGroup from "./console-radio-group.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleSwitch from "./console-switch.vue";
import ConsoleTextarea from "./console-textarea.vue";

import type { ConsoleSchemaField, ConsoleSchemaFieldKind } from "../client/schema-form";

defineOptions({ name: "ConsoleSchemaField" });

const ConsoleSchemaDateInput = defineAsyncComponent(() => import("./console-schema-date-input.vue"));
const ConsoleMarkdownEditor = defineAsyncComponent(() => import("./console-markdown-editor.vue"));

const props = defineProps<{
  depth?: number;
  disabled?: boolean;
  errors: Readonly<Record<string, string[]>>;
  field: ConsoleSchemaField;
  parent?: string;
  parentLabel?: string;
  parentOptional?: boolean;
}>();

const emit = defineEmits<{
  submit: [];
}>();

const model = defineModel<unknown>();

const path = computed(() => (props.parent ? `${props.parent}.${props.field.name}` : props.field.name));
const inputId = computed(() => `field-${path.value.replace(/[^a-zA-Z0-9_-]/g, "-")}`);
const error = computed(() => {
  const own = consoleOwn(props.errors, path.value) ?? [];
  const nested = props.field.kind === "object" ? [] : Object.entries(props.errors)
    .filter(([key]) => key.startsWith(`${path.value}.`))
    .flatMap(([, messages]) => messages);
  const messages = [...own, ...nested];
  return messages.length ? messages.join(" ") : blurIssue.value ?? jsonError.value;
});
const nestedError = computed(() => Object.keys(props.errors).some(key => key.startsWith(`${path.value}.`)));
const missing = computed(() => props.field.required && !props.parentOptional && props.field.kind !== "boolean" && props.field.kind !== "object"
  && (model.value === undefined || model.value === null || model.value === "" || (Array.isArray(model.value) && !model.value.length)));

const icons: Record<ConsoleSchemaFieldKind, string> = {
  blob: "i-lucide-image",
  boolean: "i-lucide-square-check",
  color: "i-lucide-palette",
  date: "i-lucide-calendar",
  "date-time": "i-lucide-calendar-clock",
  enum: "i-lucide-circle-chevron-down",
  "enum-list": "i-lucide-list-checks",
  integer: "i-lucide-hash",
  json: "i-lucide-braces",
  list: "i-lucide-list",
  markdown: "i-lucide-pilcrow",
  number: "i-lucide-hash",
  object: "i-lucide-list-tree",
  reference: "i-lucide-file-symlink",
  "reference-list": "i-lucide-files",
  string: "i-lucide-type",
  "string-list": "i-lucide-tags",
  text: "i-lucide-align-left",
};
const icon = computed(() => {
  if (props.field.kind === "blob" && record(props.field.schema["x-vitehub-blob"]).kind !== "image") return "i-lucide-paperclip";
  return props.field.image ? "i-lucide-image" : icons[props.field.kind];
});
const level = computed(() => props.depth ?? 0);

const blurValidated = computed(() => ["color", "integer", "number", "string", "string-list", "text"].includes(props.field.kind));
const blurIssue = ref<string>();
const labelled = computed(() => (props.parentLabel ? { ...props.field, label: `${props.parentLabel} ${consoleLabelInSentence(props.field.label)}` } : props.field));

function validate(): void {
  if (!blurValidated.value) return;
  const field = props.parentOptional ? { ...labelled.value, required: false } : labelled.value;
  blurIssue.value = consoleFieldValueIssue(field, model.value);
}

watch(model, (value) => {
  if (blurIssue.value && !consoleFieldValueIssue(props.parentOptional ? { ...labelled.value, required: false } : labelled.value, value)) blurIssue.value = undefined;
});

function record(value: unknown): Record<string, unknown> {
  return value instanceof Object && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function onTextKeydown(event: KeyboardEvent): void {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    emit("submit");
  }
}

const text = computed({
  get: () => (String(model.value) === model.value ? model.value : model.value === undefined || model.value === null ? "" : String(model.value)),
  set: (value: string) => {
    model.value = value;
  },
});

const number = computed({
  get: () => (Number(model.value) === model.value && Number.isFinite(model.value) ? model.value : null),
  set: (value: number | null | undefined) => {
    model.value = value === null || value === undefined || Number.isNaN(value) ? undefined : value;
  },
});

const boolean = computed({
  get: () => model.value === true,
  set: (value: boolean) => {
    model.value = value;
  },
});

const list = computed({
  get: () => (Array.isArray(model.value) ? model.value.map(String) : []),
  set: (value: string[]) => {
    model.value = value;
  },
});

const hexColor = computed(() => consoleHexColor(model.value));
const swatch = computed({
  get: () => hexColor.value ?? "",
  set: (value: string) => {
    model.value = value;
  },
});

const enumItems = computed(() => (props.field.enum ?? []).map(option => ({ label: String(option), value: option })));
const enumValue = computed({
  get: () => (String(model.value) === model.value || Number(model.value) === model.value ? model.value : undefined),
  set: (value: string | number | undefined) => {
    model.value = value;
  },
});
const enumSegmentKey = (option: string | number) => `${typeof option}:${String(option)}`;
const enumSegments = computed(() => enumItems.value.map(item => ({ ...item, value: enumSegmentKey(item.value) })));
const enumSegment = computed({
  get: () => (enumValue.value === undefined ? undefined : enumSegmentKey(enumValue.value)),
  set: (value: string | undefined) => {
    model.value = props.field.enum?.find(option => enumSegmentKey(option) === value);
  },
});

const unavailableEnums = computed((): unknown[] => {
  const value = model.value;
  return Array.isArray(value) ? value.filter(entry => !props.field.enum?.includes(entry)) : [];
});
const enumList = computed(() => consoleEnumListValue(props.field, model.value));
function updateEnumList(value: unknown): void {
  model.value = [...consoleEnumListValue(props.field, value), ...unavailableEnums.value];
}
function toggleEnum(option: string | number, checked: boolean): void {
  updateEnumList(checked ? [...enumList.value, option] : enumList.value.filter(entry => entry !== option));
}
function removeUnavailableEnum(index: number): void {
  model.value = [...enumList.value, ...unavailableEnums.value.filter((_, position) => position !== index)];
}
function unavailableEnumLabel(value: unknown): string {
  return typeof value === "string" && value ? value : JSON.stringify(value) ?? String(value);
}

const jsonText = ref("");
const jsonError = ref<string>();
watch(
  () => model.value,
  (value) => {
    if (props.field.kind !== "json") return;
    try {
      if (JSON.stringify(JSON.parse(jsonText.value || "null")) === JSON.stringify(value ?? null)) return;
    }
    catch {
      // Replace invalid text with the current value below.
    }
    jsonText.value = value === undefined ? "" : JSON.stringify(value, null, 2);
    jsonError.value = undefined;
  },
  { immediate: true },
);
function updateJson(value: string): void {
  jsonText.value = value;
  if (!value.trim()) {
    model.value = undefined;
    jsonError.value = undefined;
    return;
  }
  try {
    model.value = JSON.parse(value);
    jsonError.value = undefined;
  }
  catch {
    jsonError.value = "Enter valid JSON.";
  }
}

const blob = computed(() => {
  const hint = record(props.field.schema["x-vitehub-blob"]);
  const accept = Array.isArray(hint.accept) ? hint.accept.filter(entry => String(entry) === entry) : undefined;
  return { accept, kind: hint.kind === "image" ? "image" as const : "file" as const, store: String(hint.store) === hint.store ? hint.store : undefined };
});

const expanded = ref(false);
watch(nestedError, (invalid) => {
  if (invalid) expanded.value = true;
}, { immediate: true });
const parts = computed(() => consoleValueParts(props.field, model.value));
const summary = computed(() => consoleValueSummary(props.field, model.value));

const picker = useConsoleMediaPicker();
async function chooseImage(): Promise<void> {
  const image = props.field.image;
  if (!picker || !image || props.disabled) return;
  const [picked] = await picker.pick({ files: [], kind: "image" });
  if (!picked) return;
  const next = withChild(model.value, image.src, picked.src);
  if (image.alt) next[image.alt] = picked.alt ?? "";
  model.value = next;
}

const imageSource = computed(() => {
  const source = props.field.image ? record(model.value)[props.field.image.src] : undefined;
  if (String(source) !== source || !source.trim()) return undefined;
  return picker?.resolveSrc?.(source.trim()) ?? source.trim();
});
const imageAlt = computed(() => {
  const alt = props.field.image?.alt ? record(model.value)[props.field.image.alt] : undefined;
  return String(alt) === alt ? alt : "";
});
const imageFailed = ref(false);
watch(imageSource, () => {
  imageFailed.value = false;
});

const listField = computed(() => (props.field.kind === "list" && props.field.item ? { ...props.field, item: props.field.item } : undefined));
const listCount = computed(() => {
  const count = Array.isArray(model.value) ? model.value.length : 0;
  return count === 1 ? "1 item" : `${count} items`;
});

function child(name: string): unknown {
  return record(model.value)[name];
}

function withChild(object: unknown, name: string, value: unknown): Record<string, unknown> {
  const next = { ...record(object) };
  if (value === undefined) delete next[name];
  else next[name] = value;
  return next;
}

function updateChild(name: string, value: unknown): void {
  model.value = withChild(model.value, name, value);
}
</script>

<template>
  <div v-if="field.kind === 'object'" class="grid grid-cols-1">
    <ConsolePropertyRow :icon="icon" :label="field.label" :description="field.description" :control="inputId" :depth="level" :error="consoleOwn(errors, path)?.join(' ')">
      <!-- A field value, not an action: it reads in the type of the ghost fields beside it, which UButton does not. -->
      <button
        :id="inputId"
        type="button"
        class="flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-sm hover:bg-elevated pointer-coarse:text-base"
        :aria-expanded="expanded"
        :aria-controls="`${inputId}-fields`"
        @click="expanded = !expanded"
      >
        <span v-if="field.image" class="vitehub-image-backdrop grid h-5 w-8 shrink-0 place-items-center overflow-hidden rounded-md p-0.5 outline outline-(--border) -outline-offset-1">
          <img v-if="imageSource && !imageFailed" :src="imageSource" alt="" class="size-full object-contain" @error="imageFailed = true">
          <Icon v-else name="i-lucide-image" class="size-3 text-dimmed" aria-hidden="true" />
        </span>
        <span v-if="field.image && (imageAlt || imageSource)" class="min-w-0 truncate">
          <span class="text-highlighted">{{ imageAlt || "No alt text" }}</span>
          <span v-if="imageSource" class="ms-2 text-dimmed">{{ imageSource }}</span>
        </span>
        <span v-else-if="parts.length" class="min-w-0 truncate">
          <template v-for="(part, index) in parts" :key="part.label">
            <span class="text-dimmed" :class="index ? 'ms-3' : ''">{{ part.label }}</span>
            <span v-if="part.text" class="ms-1.5 text-highlighted">{{ part.text }}</span>
          </template>
        </span>
        <span v-else class="truncate" :class="summary ? 'text-highlighted' : 'text-dimmed'">{{ summary || "Empty" }}</span>
        <Icon name="i-lucide-chevron-right" class="ms-auto size-3.5 shrink-0 text-dimmed" :class="expanded ? 'rotate-90' : ''" aria-hidden="true" />
      </button>
    </ConsolePropertyRow>
    <div v-if="expanded" :id="`${inputId}-fields`" class="grid grid-cols-1 ms-3 border-s border-default ps-[calc(0.75rem-1px)]">
      <ConsolePropertyRow v-if="field.image && picker && !disabled" icon="i-lucide-image" label="Media" :depth="level + 1">
        <Button type="button" data-variant="ghost" data-size="sm" @click="chooseImage"><span data-slot="label">Choose image…</span></Button>
      </ConsolePropertyRow>
      <ConsolePropertyRow v-if="field.image && imageSource && !imageFailed" icon="i-lucide-eye" label="Preview" :depth="level + 1">
        <div class="px-2.5 py-1.5">
          <img :src="imageSource" :alt="imageAlt" class="vitehub-image-backdrop max-h-24 max-w-full rounded-md object-contain p-2 outline outline-(--border) -outline-offset-1" @error="imageFailed = true">
        </div>
      </ConsolePropertyRow>
      <ConsoleSchemaField
        v-for="nested in field.fields"
        :key="nested.name"
        :depth="level + 1"
        :disabled="disabled"
        :errors="errors"
        :field="nested"
        :model-value="child(nested.name)"
        :parent="path"
        :parent-label="field.label"
        :parent-optional="!field.required"
        @update:model-value="updateChild(nested.name, $event)"
        @submit="emit('submit')"
      />
    </div>
  </div>

  <div v-else-if="listField" class="grid grid-cols-1">
    <ConsolePropertyRow :icon="icon" :label="field.label" :description="field.description" :depth="level" :error="error" :missing="missing && !error">
      <p class="flex h-8 items-center px-2.5 text-base text-dimmed tabular-nums md:text-sm">{{ listCount }}</p>
    </ConsolePropertyRow>
    <ConsoleSchemaList v-model="model" :field="listField" :depth="level" :input-id="inputId" :disabled="disabled">
      <template #item="{ depth: itemDepth, index, update: updateItem, value }">
        <template v-if="listField.item.kind === 'object'">
          <ConsoleSchemaField
            v-for="nested in listField.item.fields"
            :key="nested.name"
            :depth="itemDepth"
            :disabled="disabled"
            :errors="errors"
            :field="nested"
            :model-value="record(value)[nested.name]"
            :parent="`${path}.${index}`"
            :parent-label="field.label"
            @update:model-value="updateItem(withChild(value, nested.name, $event))"
            @submit="emit('submit')"
          />
        </template>
        <ConsoleSchemaField
          v-else
          :depth="itemDepth"
          :disabled="disabled"
          :errors="errors"
          :field="{ ...listField.item, name: String(index), label: String(index + 1) }"
          :model-value="value"
          :parent="path"
          :parent-label="field.label"
          @update:model-value="updateItem($event)"
          @submit="emit('submit')"
        />
      </template>
    </ConsoleSchemaList>
  </div>

  <ConsolePropertyRow
    v-else
    :icon="icon"
    :label="field.label"
    :description="field.description"
    :control="inputId"
    :depth="level"
    :error="error"
    :missing="missing && !error"
    :wide="field.kind === 'markdown'"
    @focusout="validate"
  >
    <ConsoleInput
      v-if="field.kind === 'string'"
      :id="inputId"
      v-model="text"
      v-bind="consoleTextInputAttributes(field)"
      class="w-full"
      variant="ghost"
      placeholder="Empty"
      :invalid="Boolean(error)"
      :disabled="disabled"
      :maxlength="field.maxLength"
      :aria-invalid="error ? 'true' : undefined"
      :aria-describedby="error ? `${inputId}-error` : undefined"
    />
    <div v-else-if="field.kind === 'color'" class="flex w-full items-center gap-1 ps-2.5">
      <input
        v-model="swatch"
        type="color"
        data-console="color-swatch"
        :data-empty="hexColor ? undefined : ''"
        :disabled
        :aria-label="`Pick ${consoleLabelInSentence(field.label)}`"
      >
      <ConsoleInput
        :id="inputId"
        v-model="text"
        class="w-full max-w-40 font-mono"
        variant="ghost"
        placeholder="Empty"
        spellcheck="false"
        autocomplete="off"
        :invalid="Boolean(error)"
        :disabled
        :aria-invalid="error ? 'true' : undefined"
        :aria-describedby="error ? `${inputId}-error` : undefined"
      />
    </div>
    <ConsoleMarkdownEditor
      v-else-if="field.kind === 'markdown'"
      v-model="text"
      active
      :field="inputId"
      :label="field.label"
      :disabled
    />
    <ConsoleTextarea
      v-else-if="field.kind === 'text'"
      :id="inputId"
      v-model="text"
      class="w-full"
      variant="ghost"
      autoresize
      :rows="1"
      placeholder="Empty"
      :invalid="Boolean(error)"
      :disabled="disabled"
      :maxlength="field.maxLength"
      :aria-invalid="error ? 'true' : undefined"
      :aria-describedby="error ? `${inputId}-error` : undefined"
      @keydown="onTextKeydown"
    />
    <NumberInput
      v-else-if="field.kind === 'number' || field.kind === 'integer'"
      v-model:value="number"
      data-console="number-input"
      class="group/number w-full max-w-48 tabular-nums"
      :data-invalid="error ? '' : undefined"
      :disabled="disabled || undefined"
      :min="field.minimum"
      :max="field.maximum"
      :step="field.kind === 'integer' ? 1 : 0.01"
    >
      <NumberInputControl
        :id="inputId"
        data-console="number-control"
        placeholder="Empty"
        role="spinbutton"
        :aria-valuenow="number ?? undefined"
        :aria-valuemin="field.minimum"
        :aria-valuemax="field.maximum"
        :aria-invalid="error ? 'true' : undefined"
      />
      <span data-console="number-increment">
        <NumberInputIncrement aria-label="Increment" class="opacity-0 group-hover/number:opacity-100 group-focus-within/number:opacity-100">
          <Icon name="i-lucide-chevron-up" data-console="number-icon" />
        </NumberInputIncrement>
      </span>
      <span data-console="number-decrement">
        <NumberInputDecrement aria-label="Decrement" class="opacity-0 group-hover/number:opacity-100 group-focus-within/number:opacity-100">
          <Icon name="i-lucide-chevron-down" data-console="number-icon" />
        </NumberInputDecrement>
      </span>
    </NumberInput>
    <div v-else-if="field.kind === 'boolean'" class="flex h-8 items-center px-2.5">
      <ConsoleSwitch :id="inputId" v-model="boolean" size="sm" :disabled="disabled" />
    </div>
    <div v-else-if="field.kind === 'enum' && consoleEnumControl(field) === 'segmented'" class="flex min-h-8 items-center px-1">
      <ConsoleRadioGroup
        :id="inputId"
        v-model="enumSegment"
        variant="segmented"
        :items="enumSegments"
        :invalid="Boolean(error)"
        :disabled="disabled"
        :aria-label="field.label"
        :aria-invalid="error ? 'true' : undefined"
        :aria-describedby="error ? `${inputId}-error` : undefined"
      />
    </div>
    <ConsoleSelect
      v-else-if="field.kind === 'enum'"
      :id="inputId"
      v-model="enumValue"
      class="w-full max-w-64"
      content-class="console-schema-enum-options"
      variant="ghost"
      :items="enumItems"
      :invalid="Boolean(error)"
      :disabled="disabled"
      :placeholder="field.required ? 'Choose…' : 'None'"
      :aria-invalid="error ? 'true' : undefined"
    />
    <div
      v-else-if="field.kind === 'enum-list' && consoleEnumControl(field) === 'checkboxes'"
      :id="inputId"
      role="group"
      class="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 px-2.5 py-1.5"
      :aria-label="field.label"
      :aria-describedby="error ? `${inputId}-error` : undefined"
    >
      <ConsoleCheckbox
        v-for="option in field.enum"
        :key="enumSegmentKey(option)"
        :label="String(option)"
        :model-value="enumList.includes(option)"
        :disabled="disabled"
        @update:model-value="toggleEnum(option, $event)"
      />
    </div>
    <ConsoleSelect
      v-else-if="field.kind === 'enum-list'"
      :id="inputId"
      :model-value="enumList"
      class="w-full"
      variant="ghost"
      multiple
      chips
      search
      :items="enumItems"
      :invalid="Boolean(error)"
      :disabled="disabled"
      placeholder="Empty"
      :aria-invalid="error ? 'true' : undefined"
      @update:model-value="updateEnumList"
    />
    <ConsoleSchemaDateInput
      v-else-if="field.kind === 'date' || field.kind === 'date-time'"
      :id="inputId"
      v-model="model"
      :kind="field.kind"
      :label="field.label"
      :disabled="disabled"
      :invalid="Boolean(error)"
    />
    <TagsInput
      v-else-if="field.kind === 'string-list'"
      :value="list"
      data-console="tags-input"
      class="w-full"
      :data-invalid="error ? '' : undefined"
      :disabled="disabled || undefined"
      @update:value="list = $event"
    >
      <TagsInputItem v-for="tag in list" :key="tag" :value="tag" data-console="tags-item">
        <TagsInputItemText :value="tag">{{ tag }}</TagsInputItemText>
        <TagsInputItemDelete :value="tag" data-console="tags-delete">
          <Icon name="i-lucide-x" data-console="tags-delete-icon" />
          <span class="sr-only">Remove</span>
        </TagsInputItemDelete>
      </TagsInputItem>
      <TagsInputInput
        :id="inputId"
        data-console="tags-control"
        :placeholder="list.length ? (disabled ? undefined : 'Add…') : 'Empty'"
        :aria-invalid="error ? 'true' : undefined"
      />
    </TagsInput>
    <ConsoleReferenceField
      v-else-if="field.collection && (field.kind === 'reference' || field.kind === 'reference-list')"
      :key="field.collection"
      v-model="model"
      :input-id
      :collection="field.collection"
      :multiple="field.kind === 'reference-list'"
      :required="field.required && !parentOptional"
      :label="field.label"
      :invalid="Boolean(error)"
      :disabled
    />
    <ConsoleMediaField
      v-else-if="field.kind === 'blob'"
      v-model="model"
      :input-id="inputId"
      :kind="blob.kind"
      :accept="blob.accept"
      :store="blob.store"
      :label="field.label"
      :disabled="disabled"
    />
    <ConsoleTextarea
      v-else
      :id="inputId"
      :model-value="jsonText"
      class="w-full font-mono"
      variant="ghost"
      autoresize
      :rows="1"
      :disabled="disabled"
      placeholder="JSON value"
      :aria-invalid="error ? 'true' : undefined"
      @update:model-value="updateJson(String($event ?? ''))"
      @keydown="onTextKeydown"
    />
    <ul v-if="field.kind === 'enum-list' && unavailableEnums.length" class="space-y-1 px-2.5 py-1.5 text-sm">
      <li v-for="(entry, index) in unavailableEnums" :key="index" class="flex flex-wrap items-center gap-x-2">
        <span class="min-w-0 wrap-anywhere text-error">{{ unavailableEnumLabel(entry) }} (not in schema)</span>
        <button
          type="button"
          class="rounded-sm text-muted underline hover:text-default disabled:opacity-50"
          :aria-label="`Remove ${unavailableEnumLabel(entry)}`"
          :disabled="disabled"
          @click="removeUnavailableEnum(index)"
        >Remove</button>
      </li>
    </ul>
  </ConsolePropertyRow>
</template>

<style>
/* A checkerboard behind image previews, so transparent areas of the artwork stay visible. */
.vitehub-image-backdrop {
  background-color: var(--background);
  background-image: conic-gradient(var(--ui-bg-accented) 25%, transparent 0 50%, var(--ui-bg-accented) 0 75%, transparent 0);
  background-size: 12px 12px;
}
</style>
