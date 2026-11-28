<script setup lang="ts">
import { computed, useAttrs, useSlots } from "vue";
import type { AttachmentTriggerSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
defineSlots<AttachmentTriggerSlots>();
const attrs = useAttrs();
const slots = useSlots();
const part = computed(() => ({ ...attrs, "data-focus-inset": "", "data-slot": "attachment-trigger" }));
const children = () => slots.default?.();
</script>

<template>
  <slot name="render" :props="part" :children="children">
    <button type="button" v-bind="part"><slot /></button>
  </slot>
</template>
