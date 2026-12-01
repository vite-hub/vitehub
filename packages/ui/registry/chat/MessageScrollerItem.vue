<script setup lang="ts">
import { useAttrs, useSlots } from "vue";
import { useMessageScrollerItem } from "../../src/headless/message-scroller.ts";
import type { MessageScrollerItemProps, MessageScrollerPartSlots } from "./types.ts";

defineOptions({ name: "MessageScrollerItem", inheritAttrs: false });
const { messageId, scrollAnchor = false } = defineProps<MessageScrollerItemProps>();
defineSlots<MessageScrollerPartSlots>();
const attrs = useAttrs();
const slots = useSlots();
const item = useMessageScrollerItem({ messageId: () => messageId, scrollAnchor: () => scrollAnchor });
const part = () => item(attrs);
const children = () => slots.default?.();
</script>

<template>
  <slot name="render" :props="part()" :children="children">
    <div v-bind="part()" data-slot="message-scroller-item"><slot /></div>
  </slot>
</template>
