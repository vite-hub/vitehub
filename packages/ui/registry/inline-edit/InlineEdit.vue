<script setup lang="ts">
import "../core/vitehub.css";
import "./inline-edit.css";
import { shake } from "../../src/motion/helpers/shake.ts";
import { LoaderCircle, RefreshCw } from "@lucide/vue";
import { nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch } from "vue";
import { announce, prepareAnnouncer } from "../core/announce.ts";
import type {
  InlineEditEmits,
  InlineEditExposed,
  InlineEditProps,
  InlineEditSlots,
} from "./types.ts";
import { createInlineEdit } from "./use-inline-edit.ts";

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
const composing = ref(false);
let blurredDuringComposition = false;
let unmounting = false;
let finishRequest = 0;
const edit = createInlineEdit(
  {
    value: () => props.modelValue ?? uncontrolled.value,
    save: (value) => props.save?.(value),
    validate: (value) => props.validate?.(value),
    autosave: () => props.autosave,
    trim: () => !props.keepSpaces,
    required: () => props.required,
    errorLabel: () => props.errorLabel,
    onSaved: (value) => {
      if (unmounting) return;
      uncontrolled.value = value;
      emit("update:modelValue", value);
      emit("save", { value });
      announce(field.value, props.savedLabel);
    },
    onError: (error) => {
      if (!unmounting) emit("error", { error });
    },
  },
  () => composing.value,
);
const { draft, status, error } = edit;

onBeforeUnmount(() => {
  edit.dispose();
  unmounting = true;
});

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
  finishRequest++;
  edit.cancel();
  emit("cancel");
}

async function finish() {
  const request = ++finishRequest;
  if ((await commit()) && request === finishRequest && !edit.dirty.value && !composing.value)
    field.value?.blur();
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || composing.value) return;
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

function readInput(event: Event) {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
    draft.value = target.value;
}

function onInput(event: Event) {
  if (!composing.value && !("isComposing" in event && event.isComposing)) readInput(event);
}

function onCompositionStart() {
  composing.value = true;
}

function onCompositionEnd(event: Event) {
  if (!composing.value) return;
  composing.value = false;
  readInput(event);
  if (blurredDuringComposition) {
    blurredDuringComposition = false;
    onBlur();
  }
}

function onFocus() {
  blurredDuringComposition = false;
  if (props.selectOnFocus) field.value?.select();
}

function onBlur() {
  if (composing.value) {
    blurredDuringComposition = true;
    return;
  }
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
      :value="composing && field ? field.value : draft"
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
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @change="onCompositionEnd"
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
          <RefreshCw aria-hidden="true" />
          {{ retryLabel }}
        </button>
      </span>
    </slot>
  </span>
</template>
