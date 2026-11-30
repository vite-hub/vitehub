<script setup lang="ts">
import "../core/vitehub.css";
import "./tags-input.css";
import { X } from "@lucide/vue";
import { computed, useTemplateRef, watch } from "vue";
import { tagsInputParts as parts } from "./parts.ts";
import type { TagsInputEmits, TagsInputProps, TagsInputSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const model = defineModel<string[] | undefined>({ default: undefined });
const {
  defaultValue,
  placeholder,
  delimiter = ",",
  max,
  addOnPaste = false,
  addOnBlur = false,
  removeLabel = "Remove",
  size = "md",
  variant = "outline",
  invalid = false,
  disabled = false,
  name,
} = defineProps<TagsInputProps>();
defineEmits<TagsInputEmits>();
defineSlots<TagsInputSlots>();

const tags = computed(() => model.value ?? defaultValue ?? []);
const update = (value: string[]) => {
  model.value = value;
};
const initialTags = [...(model.value ?? defaultValue ?? [])];
const input = useTemplateRef<InstanceType<typeof parts.Input>>("input");

watch(input, (part, _, onCleanup) => {
  const element = part?.$el;
  if (!(element instanceof HTMLInputElement)) return;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const reset = (event: Event) => {
    if (event.target !== element.form) return;
    clearTimeout(pending);
    pending = setTimeout(() => {
      if (!event.defaultPrevented) update([...initialTags]);
    });
  };
  element.ownerDocument.addEventListener("reset", reset, true);
  onCleanup(() => {
    clearTimeout(pending);
    element.ownerDocument.removeEventListener("reset", reset, true);
  });
});
</script>

<template>
  <parts.Root
    :value="tags"
    :delimiter="delimiter"
    :max="max"
    :add-on-paste="addOnPaste || undefined"
    :add-on-blur="addOnBlur || undefined"
    :disabled="disabled || undefined"
    :name="name"
    :data-size="size"
    :data-variant="variant"
    v-bind="invalid ? { 'data-invalid': '' } : {}"
    @update:value="update"
  >
    <parts.Item v-for="tag in tags" :key="tag" :value="tag">
      <parts.ItemText :value="tag">{{ tag }}</parts.ItemText>
      <parts.ItemDelete :value="tag">
        <slot name="remove-icon"><X aria-hidden="true" /></slot>
        <span data-slot="tags-input-remove-label">{{ removeLabel }}</span>
      </parts.ItemDelete>
    </parts.Item>
    <parts.Input ref="input" v-bind="{ ...$attrs, ...(invalid ? { 'aria-invalid': 'true' } : {}) }" :placeholder="placeholder" />
    <template v-if="name">
      <parts.HiddenInput v-for="tag in tags" :key="tag" :value="tag" />
    </template>
  </parts.Root>
</template>
