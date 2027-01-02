<script setup lang="ts">
import { morphText } from "../../src/motion/helpers/text.ts";
import { type ComponentPublicInstance, createTextVNode, type VNode, watch } from "vue";
import { elementOf } from "./element.ts";
import type { MorphTextProps, MorphTextSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { text } = defineProps<MorphTextProps>();
defineSlots<MorphTextSlots<VNode>>();

const seed = text;
let element: HTMLElement | undefined;
function setElement(value: Element | ComponentPublicInstance | null) {
  const next = elementOf(value);
  if (!next) return;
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
