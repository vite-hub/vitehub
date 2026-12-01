<script setup lang="ts">
import { CollapsiblePanel } from "@ui-sdk/vue/collapsible";
import type { TraceCollapsibleContentSlots } from "./types.ts";

defineOptions({ name: "TraceCollapsibleContent", inheritAttrs: false });
defineSlots<TraceCollapsibleContentSlots>();
</script>

<template>
  <CollapsiblePanel>
    <template #render="{ props: part, children }">
      <div v-bind="part" data-slot="trace-collapsible-content"><component :is="children" /></div>
    </template>
    <div v-bind="$attrs" data-slot="trace-collapsible-content-inner"><slot /></div>
  </CollapsiblePanel>
</template>
