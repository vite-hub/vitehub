<script setup lang="ts">
import "../core/vitehub.css";
import "./empty.css";
import { CircleAlert } from "@lucide/vue";
import EmptyContent from "./EmptyContent.vue";
import EmptyDescription from "./EmptyDescription.vue";
import EmptyHeader from "./EmptyHeader.vue";
import EmptyMedia from "./EmptyMedia.vue";
import EmptyTitle from "./EmptyTitle.vue";
import type { EmptyProps, EmptySlots } from "./types.ts";

const { title, description, tone = "neutral", size = "md", variant = "ghost" } = defineProps<EmptyProps>();
defineSlots<EmptySlots>();
</script>

<template>
  <div data-slot="empty" :data-size="size" :data-tone="tone" :data-variant="variant">
    <slot>
      <EmptyHeader :role="tone === 'error' ? 'alert' : 'status'">
        <EmptyMedia v-if="$slots.icon || tone === 'error'" aria-hidden="true">
          <slot name="icon"><CircleAlert /></slot>
        </EmptyMedia>
        <EmptyTitle v-if="title">{{ title }}</EmptyTitle>
        <EmptyDescription v-if="description">{{ description }}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent v-if="$slots.actions"><slot name="actions" /></EmptyContent>
    </slot>
  </div>
</template>
