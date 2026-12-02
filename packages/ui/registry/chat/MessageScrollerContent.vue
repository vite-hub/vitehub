<script setup lang="ts">
import { useAttrs, useSlots } from "vue";
import { useMessageScrollerContent } from "../../src/headless/message-scroller.ts";
import type { MessageScrollerContentProps, MessageScrollerPartSlots } from "./types.ts";

defineOptions({ name: "MessageScrollerContent", inheritAttrs: false });
const { items = [], jumpOnPrepend = false } = defineProps<MessageScrollerContentProps>();
defineSlots<MessageScrollerPartSlots>();
const attrs = useAttrs();
const slots = useSlots();
const content = useMessageScrollerContent({ items: () => items, jumpOnPrepend: () => jumpOnPrepend });
const part = () => content(attrs);
const children = () => slots.default?.();
</script>

<template>
  <slot name="render" :props="part()" :children="children">
    <div v-bind="part()" data-slot="message-scroller-content"><slot /></div>
  </slot>
</template>
