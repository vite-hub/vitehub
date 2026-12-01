<script setup lang="ts">
import { useAttrs, useSlots } from "vue";
import { useMessageScrollerViewport } from "../../src/headless/message-scroller.ts";
import type { MessageScrollerPartSlots } from "./types.ts";

defineOptions({ name: "MessageScrollerViewport", inheritAttrs: false });
defineSlots<MessageScrollerPartSlots>();
const attrs = useAttrs();
const slots = useSlots();
const viewport = useMessageScrollerViewport();
const part = () => viewport(attrs);
const children = () => slots.default?.();
</script>

<template>
  <slot name="render" :props="part()" :children="children">
    <div v-bind="part()" data-slot="message-scroller-viewport"><slot /></div>
  </slot>
</template>
