<script setup lang="ts">
import { rollNumber } from "@vite-hub/ui/motion";
import { type ComponentPublicInstance, createTextVNode, shallowRef, type VNode, watch } from "vue";
import { elementOf } from "./element.ts";
import type { RollNumberProps, RollNumberSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const props = defineProps<RollNumberProps>();
defineSlots<RollNumberSlots<VNode>>();

const format = (value: number) => props.text ?? (props.format ?? String)(value);
const seed = format(props.value);
const element = shallowRef<HTMLElement>();
function setElement(value: Element | ComponentPublicInstance | null) {
  const next = elementOf(value);
  if (!next) return;
  if (element.value && next !== element.value) next.textContent = format(props.value);
  element.value = next;
}
watch(() => [element.value, props.value, props.text, props.format] as const, ([root, value]) => {
  if (root) rollNumber(root, value, format);
}, { flush: "post" });
</script>

<template>
  <slot name="render" :props="{ ...$attrs, 'data-slot': 'roll-number', style: [$attrs.style, { fontVariantNumeric: 'tabular-nums' }], ref: setElement }" :children="createTextVNode(seed)">
    <span v-bind="$attrs" :ref="setElement" data-slot="roll-number" :style="{ fontVariantNumeric: 'tabular-nums' }">{{ seed }}</span>
  </slot>
</template>
