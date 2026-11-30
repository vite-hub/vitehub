<script setup lang="ts">
import { useAttrs, useSlots } from "vue";
import { useMessageScrollerButton } from "../../src/headless/message-scroller.ts";
import type { MessageScrollerButtonProps, MessageScrollerButtonSlots } from "./types.ts";

defineOptions({ name: "MessageScrollerButton", inheritAttrs: false });
const { behavior = "smooth" } = defineProps<MessageScrollerButtonProps>();
defineSlots<MessageScrollerButtonSlots>();
const attrs = useAttrs();
const slots = useSlots();
const button = useMessageScrollerButton(() => behavior);
const part = () => button.part(attrs);
const children = () => slots.default?.({ scrollToEnd: button.scrollToEnd });
</script>

<template>
  <slot name="render" :props="part()" :children="children">
    <button v-bind="part()" data-slot="message-scroller-button"><slot :scroll-to-end="button.scrollToEnd">↓</slot></button>
  </slot>
</template>
