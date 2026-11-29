<script setup lang="ts">
import { ChevronRight } from "@lucide/vue";
import { CollapsibleTrigger } from "@ui-sdk/vue/collapsible";
import type { TraceCollapsibleTriggerSlots } from "./types.ts";

defineOptions({ name: "TraceCollapsibleTrigger" });
defineSlots<TraceCollapsibleTriggerSlots>();
</script>

<template>
  <CollapsibleTrigger>
    <template #render="{ props: part, children }">
      <button v-bind="part" data-slot="trace-collapsible-trigger"><component :is="children" /></button>
    </template>
    <slot />
    <span data-slot="trace-icon" data-trace-chevron aria-hidden="true"><slot name="icon"><ChevronRight /></slot></span>
  </CollapsibleTrigger>
</template>
