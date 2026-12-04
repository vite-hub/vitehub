<script setup lang="ts">
import { useSlots } from "vue";
import type { AttachmentTriggerSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
defineSlots<AttachmentTriggerSlots>();
const slots = useSlots();
const children = () => slots.default?.();
</script>

<template>
  <slot name="render" :props="{ ...$attrs, 'data-focus-inset': '', 'data-slot': 'attachment-trigger' }" :children="children">
    <button type="button" v-bind="$attrs" data-focus-inset data-slot="attachment-trigger"><slot /></button>
  </slot>
</template>
