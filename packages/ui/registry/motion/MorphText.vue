<script setup lang="ts">
import { morphText } from "@vite-hub/ui/motion";
import { type ComponentPublicInstance, createTextVNode, watch } from "vue";
import { elementOf } from "./element.ts";
import type { MorphTextProps, MorphTextSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { text } = defineProps<MorphTextProps>();
defineSlots<MorphTextSlots>();

// Vue renders the first text once. After that the helper owns the letters, so a render never puts the old text back.
const seed = text;
let element: HTMLElement | undefined;
function setElement(value: Element | ComponentPublicInstance | null) {
  const next = elementOf(value);
  if (!next) return;
  // A new element from the `#render` slot starts at the current text, with no morph.
  if (element && next !== element) next.textContent = text;
  element = next;
}
watch(() => text, (value) => {
  if (element) morphText(element, value);
}, { flush: "post" });
</script>

<template>
  <slot name="render" :props="{ ...$attrs, 'data-slot': 'morph-text', ref: setElement }" :children="createTextVNode(seed)">
    <span v-bind="$attrs" :ref="setElement" data-slot="morph-text">{{ seed }}</span>
  </slot>
</template>
