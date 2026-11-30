<script setup lang="ts">
import { Input } from "@ui-sdk/vue/input";
import { computed, onMounted, ref, useAttrs } from "vue";

import Icon from "./console-icon.vue";

/**
 * A ui-sdk `Input` with the props of Nuxt UI's `UInput` that the Console used. `class` goes to the wrapper and the other
 * attributes go to the `input`, as with `UInput`. `inputClass` styles the `input` itself. `invalid` draws the error ring.
 * A `number` input gives a number to `v-model`, or the text when it does not parse. `autofocus` focuses the input after
 * it mounts. The look comes from `client/form.css`.
 */
export interface ConsoleInputProps {
  type?: string;
  size?: "sm" | "md" | "lg";
  variant?: "outline" | "ghost" | "none";
  icon?: string;
  invalid?: boolean;
  autofocus?: boolean;
  inputClass?: string;
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<ConsoleInputProps>(), { type: "text", size: "sm", variant: "outline" });
const model = defineModel<string | number | null | undefined>();
const slots = defineSlots<{ trailing?(): unknown }>();
const attrs = useAttrs();

const root = ref<HTMLElement>();
const inputRef = ref<HTMLInputElement>();
const text = computed(() => model.value === null || model.value === undefined ? "" : String(model.value));
const inputAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs;
  return rest;
});

function update(value: string) {
  if (props.type !== "number") {
    model.value = value;
    return;
  }
  const number = Number.parseFloat(value);
  model.value = Number.isNaN(number) ? value : number;
}

onMounted(() => {
  inputRef.value = root.value?.querySelector("input") ?? undefined;
  if (props.autofocus) setTimeout(() => inputRef.value?.focus(), 0);
});

defineExpose({ inputRef });
</script>

<template>
  <div
    ref="root"
    data-console="input"
    :data-size="size"
    :data-variant="variant"
    :data-invalid="invalid || undefined"
    :data-leading="icon ? '' : undefined"
    :data-trailing="slots.trailing ? '' : undefined"
    :class="attrs.class"
    :style="attrs.style"
  >
    <Input v-bind="inputAttrs" data-console="input-control" :data-focus-ring-frame="variant === 'outline' ? (invalid ? 'error' : '') : undefined" :class="inputClass" :type="type" :model-value="text" @update:model-value="update" />
    <span v-if="icon" data-console="input-leading"><Icon :name="icon" data-console="input-icon" /></span>
    <span v-if="slots.trailing" data-console="input-trailing"><slot name="trailing" /></span>
  </div>
</template>
