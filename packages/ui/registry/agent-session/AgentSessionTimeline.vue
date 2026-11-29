<script setup lang="ts">
import { Markdown } from "@vite-hub/ui/markdown";
import type { PropType } from "vue";
import AgentSessionUserMessage from "./AgentSessionUserMessage.vue";
import AgentSessionWorkGroup from "./AgentSessionWorkGroup.vue";
import type { AgentSessionTimelineProps, AgentSessionTimelineSlots } from "./types.ts";

defineOptions({ name: "AgentSessionTimeline" });
const { items } = defineProps({
  items: { type: Array as PropType<AgentSessionTimelineProps["items"]>, required: true },
});
defineSlots<AgentSessionTimelineSlots>();
</script>

<template>
  <div data-slot="agent-session-timeline">
    <template v-for="item in items" :key="item.id">
      <div v-if="$slots[`item-${item.type}`]" data-slot="agent-session-item">
        <slot :name="`item-${item.type}`" :item="item as never" />
      </div>
      <AgentSessionUserMessage v-else-if="item.type === 'user'" :text="item.text" />
      <div v-else-if="item.type === 'assistant'" data-slot="agent-session-assistant"><Markdown :value="item.text" /></div>
      <div v-else-if="item.type === 'divider'" data-slot="agent-session-divider" role="separator">{{ item.label }}</div>
      <AgentSessionWorkGroup v-else :label="item.label" :entries="item.entries" :default-open="item.defaultOpen">
        <template v-if="$slots['work-detail']" #detail="scope"><slot name="work-detail" v-bind="scope" /></template>
      </AgentSessionWorkGroup>
    </template>
  </div>
</template>
