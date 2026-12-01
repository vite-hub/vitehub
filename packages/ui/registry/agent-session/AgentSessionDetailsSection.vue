<script setup lang="ts">
import type { AgentSessionDetailsSectionProps, AgentSessionDetailsSectionSlots } from "./types.ts";

defineOptions({ name: "AgentSessionDetailsSection" });
const { title } = defineProps<AgentSessionDetailsSectionProps>();
defineSlots<AgentSessionDetailsSectionSlots>();
</script>

<template>
  <section data-slot="agent-session-details-section">
    <div v-if="title || $slots.actions" data-slot="agent-session-section-heading">
      <h3 v-if="title">{{ title }}</h3>
      <div v-if="$slots.actions" data-slot="agent-session-section-actions"><slot name="actions" /></div>
    </div>
    <div data-slot="agent-session-section-rows"><slot /></div>
  </section>
</template>
