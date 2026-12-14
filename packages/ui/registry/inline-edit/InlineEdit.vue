<script setup lang="ts">
import "../core/vitehub.css";
import "./inline-edit.css";
import { shake } from "@vite-hub/ui/motion";
import { LoaderCircle, RotateCw } from "@lucide/vue";
import { nextTick, onMounted, ref, useId, useTemplateRef, watch } from "vue";
import { announce, prepareAnnouncer } from "../core/announce.ts";
import type {
  InlineEditEmits,
  InlineEditExposed,
  InlineEditProps,
  InlineEditSlots,
} from "./types.ts";
import { useInlineEdit } from "./use-inline-edit.ts";

const props = withDefaults(defineProps<InlineEditProps>(), {
  modelValue: undefined,
  defaultValue: "",
  autosave: false,
  savingLabel: "Saving…",
  savedLabel: "Saved",
  errorLabel: "Couldn't save",
  retryLabel: "Retry",
});
const emit = defineEmits<InlineEditEmits>();
defineSlots<InlineEditSlots>();
const uncontrolled = ref(props.defaultValue);

const field = useTemplateRef<HTMLInputElement | HTMLTextAreaElement>("field");
const messageId = useId();
const edit = useInlineEdit({
  value: () => props.modelValue ?? uncontrolled.value,
  save: async (value) => {
    await props.save?.(value);
    uncontrolled.value = value;
    emit("update:modelValue", value);
    emit("save", { value });
  },
  validate: (value) => props.validate?.(value),
  autosave: () => props.autosave,
  trim: () => !props.keepSpaces,
  required: () => props.required,
  errorLabel: () => props.errorLabel,
  onSaved: () => announce(field.value, props.savedLabel),
  onError: (error) => emit("error", { error }),
});
const { draft, status, error } = edit;

onMounted(() => {
  prepareAnnouncer(field.value);
  fit();
});

const sizesItself = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
function fit() {
  const element = field.value;
  if (sizesItself || !props.multiline || !(element instanceof HTMLTextAreaElement)) return;
  element.style.height = "auto";
  element.style.height = `${element.scrollHeight}px`;
}
watch(draft, () => void nextTick(fit));

async function commit(): Promise<boolean> {
  const ok = await edit.commit();
  if (!ok && field.value && (status.value === "invalid" || status.value === "error"))
    shake(field.value);
  return ok;
}

function cancel() {
  edit.cancel();
  emit("cancel");
}

async function finish() {
  if (await commit()) field.value?.blur();
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    cancel();
    field.value?.blur();
    return;
  }
  if (event.key !== "Enter") return;
  const saves =
    !props.multiline || (props.submitOnEnter ? !event.shiftKey : event.metaKey || event.ctrlKey);
  if (!saves) return;
  event.preventDefault();
  void finish();
}

function onInput(event: Event) {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
    draft.value = target.value;
}

function onFocus() {
  if (props.selectOnFocus) field.value?.select();
}

function onBlur() {
  if (edit.dirty.value) void edit.commit();
}

defineExpose<InlineEditExposed>({
  focus: () => field.value?.focus(),
  commit,
  cancel,
});
</script>

<template>
  <span
    data-slot="inline-edit"
    :data-status="status"
    :data-multiline="multiline ? '' : undefined"
    :data-dirty="edit.dirty.value ? '' : undefined"
    :data-disabled="disabled ? '' : undefined"
    :data-readonly="readonly ? '' : undefined"
  >
    <component
      :is="multiline ? 'textarea' : 'input'"
      ref="field"
      :value="draft"
      data-slot="inline-edit-field"
      :type="multiline ? undefined : 'text'"
      :rows="multiline ? 1 : undefined"
      :aria-label="label"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly"
      :maxlength="maxlength"
      :aria-invalid="error ? 'true' : undefined"
      :aria-describedby="error ? messageId : undefined"
      :aria-busy="status === 'saving' ? 'true' : undefined"
      @input="onInput"
      @keydown="onKeydown"
      @focus="onFocus"
      @blur="onBlur"
    />
    <slot name="status" :status="status" :error="error" :retry="commit">
      <span v-if="status === 'saving'" data-slot="inline-edit-status" :title="savingLabel">
        <LoaderCircle data-slot="inline-edit-spinner" aria-hidden="true" />
        <span data-slot="inline-edit-sr">{{ savingLabel }}</span>
      </span>
      <span v-else-if="error" :id="messageId" data-slot="inline-edit-error" role="alert">
        {{ error }}
        <button
          v-if="status === 'error'"
          type="button"
          data-slot="inline-edit-retry"
          @click="commit"
        >
          <RotateCw aria-hidden="true" />
          {{ retryLabel }}
        </button>
      </span>
    </slot>
  </span>
</template>
