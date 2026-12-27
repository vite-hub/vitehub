<script setup lang="ts">
import "../core/vitehub.css";
import "./prompt-input.css";
import type { FileUIPart } from "ai";
import { computed, onBeforeUnmount, provide, ref, shallowRef, useAttrs, useTemplateRef } from "vue";
import { promptInputKey } from "./context.ts";
import { canSubmitPrompt, createPromptFiles, pressAction, promptLabel } from "./core.ts";
import PromptInputAttach from "./PromptInputAttach.vue";
import PromptInputAttachments from "./PromptInputAttachments.vue";
import PromptInputSubmit from "./PromptInputSubmit.vue";
import PromptInputTextarea from "./PromptInputTextarea.vue";
import PromptInputToolbar from "./PromptInputToolbar.vue";
import type { PromptInputEmits, PromptInputProps, PromptInputSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const {
  modelValue,
  defaultValue = "",
  files,
  defaultFiles,
  status = "ready",
  accept,
  single = false,
  filterFiles,
  disabled = false,
  readonly = false,
  placeholder,
  submitLabel,
} = defineProps<PromptInputProps>();
const emit = defineEmits<PromptInputEmits>();
defineSlots<PromptInputSlots>();
const attrs = useAttrs();
const form = useTemplateRef<HTMLFormElement>("form");

const localText = ref(defaultValue);
const text = computed({
  get: () => modelValue ?? localText.value,
  set: (value: string) => {
    localText.value = value;
    emit("update:modelValue", value);
  },
});
const localFiles = shallowRef<readonly FileUIPart[]>(defaultFiles ?? []);
const currentFiles = computed(() => files ?? localFiles.value);
function setFiles(next: readonly FileUIPart[]) {
  localFiles.value = next;
  emit("update:files", next);
}

const busy = ref(false);
const preparing = computed(() => busy.value);
const canSubmit = computed(() => canSubmitPrompt({ status, disabled, readonly, preparing: preparing.value, text: text.value, files: currentFiles.value }));

const attaches = shallowRef<ReadonlyArray<() => boolean>>([]);
const takesFiles = computed(() => !disabled && attaches.value.some((isDisabled) => !isDisabled()));
function addAttach(isDisabled: () => boolean) {
  attaches.value = [...attaches.value, isDisabled];
  return () => {
    attaches.value = attaches.value.filter((entry) => entry !== isDisabled);
  };
}

const reader = createPromptFiles({
  disabled: () => disabled,
  single: () => single,
  files: () => currentFiles.value,
  filterFiles: () => filterFiles,
  setPreparing: (value) => {
    busy.value = value;
  },
  setFiles,
  error: (event) => emit("error", event),
});
onBeforeUnmount(reader.connect());

function onSubmit(event: Event) {
  event.preventDefault();
  if (canSubmit.value) emit("submit", { files: currentFiles.value, text: text.value.trim() });
}

provide(promptInputKey, {
  text,
  files: currentFiles,
  status: computed(() => status),
  disabled: computed(() => disabled),
  readonly: computed(() => readonly),
  placeholder: computed(() => placeholder),
  accept: computed(() => accept),
  single: computed(() => single),
  submitLabel: computed(() => submitLabel),
  label: computed(() => promptLabel(attrs["aria-label"])),
  canSubmit,
  preparing,
  takesFiles,
  addAttach,
  addFiles: reader.add,
  removeFile: (index) => {
    if (!disabled) setFiles(currentFiles.value.filter((_, current) => current !== index));
  },
  requestSubmit: () => form.value?.requestSubmit(),
  press: () => {
    const action = pressAction(status);
    if (action === "submit") form.value?.requestSubmit();
    else if (action === "stop") emit("stop");
    else emit("retry");
  },
});
</script>

<template>
  <form ref="form" v-bind="attrs" data-slot="prompt-input" @submit="onSubmit">
    <div data-focus-frame="" data-slot="prompt-input-group">
      <slot :can-submit="canSubmit" :preparing="preparing" :status="status">
        <PromptInputAttachments />
        <PromptInputTextarea />
        <PromptInputToolbar>
          <PromptInputAttach />
          <PromptInputSubmit />
        </PromptInputToolbar>
      </slot>
    </div>
  </form>
</template>
