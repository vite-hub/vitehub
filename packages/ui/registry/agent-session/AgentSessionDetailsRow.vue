<script setup lang="ts">
import { computed, useAttrs } from "vue";
import type { AgentSessionDetailsRowProps, AgentSessionDetailsRowSlots } from "./types.ts";

defineOptions({ name: "AgentSessionDetailsRow" });
const { label, value, href, tone = "neutral", title } = defineProps<AgentSessionDetailsRowProps>();
defineSlots<AgentSessionDetailsRowSlots>();
const attrs = useAttrs();

const interactive = computed(() => Boolean(href || attrs.onClick));
const tag = computed(() => (href ? "a" : interactive.value ? "button" : "div"));
</script>

<template>
  <component
    :is="tag"
    data-slot="agent-session-details-row"
    :data-interactive="interactive ? '' : undefined"
    :data-tone="tone === 'neutral' ? undefined : tone"
    :href="href"
    :type="tag === 'button' ? 'button' : undefined"
    :title="title"
  >
    <span v-if="$slots.icon" data-slot="agent-session-row-icon" aria-hidden="true"><slot name="icon" /></span>
    <span data-slot="agent-session-row-label"><slot>{{ label }}</slot></span>
    <span v-if="value !== undefined || $slots.value" data-slot="agent-session-row-value"><slot name="value">{{ value }}</slot></span>
  </component>
</template>
