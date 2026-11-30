<script setup lang="ts">
import ConsoleDashboardToggle from "./console-dashboard-toggle.vue";

/**
 * The header row of a Console dashboard panel. The `leading`, `title`, and `trailing` slots sit on the left, `right` on
 * the right. `toggle` adds the button that opens the sidebar on a small screen, named by `toggleLabel`. The title is an
 * `h1`, or a `div` with `titleTag`. `leftClass` and `titleClass` add classes, and `bordered: false` drops the bottom
 * border.
 */
withDefaults(defineProps<{
  title?: string;
  titleTag?: "h1" | "div";
  toggle?: boolean;
  toggleLabel?: string;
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
      <ConsoleDashboardToggle v-if="toggle" v-bind="toggleLabel ? { 'aria-label': toggleLabel } : {}" />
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
