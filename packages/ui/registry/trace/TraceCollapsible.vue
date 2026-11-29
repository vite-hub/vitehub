<script setup lang="ts">
import { Collapsible } from "@ui-sdk/vue/collapsible";
import { computed } from "vue";
import type { TraceCollapsibleEmits, TraceCollapsibleProps, TraceCollapsibleSlots } from "./types.ts";

defineOptions({ name: "TraceCollapsible" });
const { open = undefined, defaultOpen = false } = defineProps<TraceCollapsibleProps>();
const emit = defineEmits<TraceCollapsibleEmits>();
defineSlots<TraceCollapsibleSlots>();

const state = computed(() => (open === undefined ? { defaultOpen } : { open }));
</script>

<template>
  <Collapsible v-bind="state" @update:open="emit('update:open', $event)">
    <template #render="{ props: part, children }">
      <div v-bind="part" data-slot="trace-collapsible"><component :is="children" /></div>
    </template>
    <slot />
  </Collapsible>
</template>
