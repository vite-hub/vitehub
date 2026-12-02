<script setup lang="ts">
import ConsoleDashboardToggle from "./console-dashboard-toggle.vue";

withDefaults(defineProps<{
  title?: string;
  titleTag?: "h1" | "div";
  toggle?: boolean;
  toggleLabel?: string;
  toggleClass?: string;
  bordered?: boolean;
  leftClass?: string;
  titleClass?: string;
}>(), { titleTag: "h1", bordered: true });
</script>

<template>
  <div
    data-slot="root"
    class="flex h-(--ui-header-height) shrink-0 items-center justify-between gap-1.5 border-default px-3 sm:px-4"
    :class="bordered ? 'border-b' : 'border-0'"
  >
    <div data-slot="left" class="flex min-w-0 items-center gap-1.5" :class="leftClass">
      <ConsoleDashboardToggle v-if="toggle" :class="toggleClass" v-bind="toggleLabel ? { 'aria-label': toggleLabel } : {}" />
      <slot name="leading" />
      <component :is="titleTag" v-if="title || $slots.title" data-slot="title" class="flex items-center gap-1.5 truncate text-sm font-medium text-highlighted" :class="titleClass">
        <slot name="title">{{ title }}</slot>
      </component>
      <slot name="trailing" />
    </div>
    <div data-slot="right" class="flex shrink-0 items-center gap-1.5">
      <slot name="right" />
    </div>
  </div>
</template>
