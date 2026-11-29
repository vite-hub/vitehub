<script setup lang="ts">
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/vue/segmented-control";

const kind = defineModel<"app" | "site">({ required: true });

function choose(value: string | null): void {
  if (value === "app" || value === "site") kind.value = value;
}
</script>

<template>
  <div class="ui-sdk">
    <SegmentedControl class="vitehub-link-kind" aria-label="What to link" :value="kind" @value-change="choose">
      <SegmentedControlIndicator />
      <SegmentedControlItem value="app">ViteHub app</SegmentedControlItem>
      <SegmentedControlItem value="site">Comments only</SegmentedControlItem>
    </SegmentedControl>
  </div>
</template>

<style>
.vitehub-link-kind[data-slot="segmented-control"] {
  display: flex;
  width: 100%;
}

/* On a narrow screen, a label wraps inside its item instead of widening the form. */
.vitehub-link-kind [data-slot="segmented-control-item"] {
  height: auto;
  min-height: 1.75rem;
  min-width: 0;
  padding-block: 0.25rem;
  text-align: center;
  text-wrap: balance;
  white-space: normal;
}

.vitehub-link-kind [data-slot="segmented-control-indicator"] {
  transition-duration: 200ms;
  transition-property: top, left, width, height;
  transition-timing-function: cubic-bezier(0.23, 1, 0.32, 1);
}

.vitehub-link-kind [data-slot="segmented-control-indicator"]:not([data-visible]) {
  visibility: hidden;
}

.vitehub-link-kind [data-slot="segmented-control-indicator"][data-activation-direction="none"] {
  transition: none;
}

@media (prefers-reduced-motion: reduce) {
  .vitehub-link-kind [data-slot="segmented-control-indicator"] {
    transition: none;
  }
}
</style>
