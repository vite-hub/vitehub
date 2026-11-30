<script setup lang="ts">
import { useSlots } from "vue";
import type { BubbleContentSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
defineSlots<BubbleContentSlots>();
const slots = useSlots();
const children = () => slots.default?.();
</script>

<template>
  <slot name="render" :props="{ ...$attrs, 'data-slot': 'bubble-content' }" :children="children">
    <div v-bind="$attrs" data-slot="bubble-content"><slot /></div>
  </slot>
</template>
