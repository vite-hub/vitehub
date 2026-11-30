<script setup lang="ts">
import "../core/vitehub.css";
import "./chat.css";
import { useAttrs, useSlots } from "vue";
import { provideMessageScroller } from "../../src/headless/message-scroller.ts";
import type { MessageScrollerProps, MessageScrollerSlots } from "./types.ts";

defineOptions({ name: "MessageScroller", inheritAttrs: false });
const { manualScroll = false, defaultScrollPosition = "end", edgeThreshold = 8, previousItemPeek = 64 } = defineProps<MessageScrollerProps>();
defineSlots<MessageScrollerSlots>();
const attrs = useAttrs();
const slots = useSlots();
const context = provideMessageScroller({
  defaultScrollPosition: () => defaultScrollPosition,
  edgeThreshold: () => edgeThreshold,
  manualScroll: () => manualScroll,
  previousItemPeek: () => previousItemPeek,
});
const scope = () => ({
  atEnd: context.atEnd.value,
  isScrollable: context.isScrollable.value,
  scrollToEnd: context.scrollToEnd,
  scrollToMessage: context.scrollToMessage,
});
const part = () => ({ ...attrs, "data-slot": "message-scroller" });
const children = () => slots.default?.(scope());
</script>

<template>
  <slot name="render" :props="part()" :children="children">
    <div v-bind="part()" data-slot="message-scroller"><slot v-bind="scope()" /></div>
  </slot>
</template>
