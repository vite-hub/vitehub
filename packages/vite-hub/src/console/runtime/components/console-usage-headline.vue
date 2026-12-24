<script setup lang="ts" generic="T extends string">
/*
 * The big numbers at the top of Usage and Analytics. Each number is a pressed toggle that picks the metric of the chart and the
 * rankings. Without `items`, it shows a skeleton with the same geometry, so the numbers do not move the page when they
 * arrive. A long value widens its item, and the next item wraps, so a value never overflows. In a narrow `usage-main`
 * container, each number is one row: label and note at the start, value at the end.
 */
import { RollNumber } from "@vite-hub/ui";

withDefaults(defineProps<{ items?: Array<{ count: number; label: string; note: string; text: string; value: T }>; label?: string }>(), { items: undefined, label: "Usage" });
const metric = defineModel<T>();
</script>

<template>
  <div v-if="!items" class="usage-headline" role="status" :aria-label="`Loading ${label.toLowerCase()}`">
    <div v-for="index in 3" :key="index" class="usage-headline__item">
      <div data-slot="skeleton" aria-hidden="true" class="usage-headline__label h-4 w-16" />
      <div data-slot="skeleton" aria-hidden="true" class="usage-headline__value-skeleton" />
      <div data-slot="skeleton" aria-hidden="true" class="usage-headline__note h-4 w-14" />
    </div>
  </div>
  <div v-else class="usage-headline" role="group" :aria-label="`${label} metric`">
    <button
      v-for="item in items"
      :key="item.value"
      type="button"
      class="usage-headline__item"
      data-touch-exact
      :aria-pressed="metric === item.value"
      @click="metric = item.value"
    >
      <span class="usage-headline__label">{{ item.label }}</span>
      <RollNumber class="usage-headline__value" :data-unavailable="item.text === 'Unavailable' || undefined" :value="item.count" :text="item.text" />
      <span class="usage-headline__note">{{ item.note }}</span>
    </button>
  </div>
</template>

<style>
.usage-headline {
  display: flex;
  flex-wrap: wrap;
  gap: 1.5rem;
}

.usage-headline__item {
  display: grid;
  flex: 1 0 9rem;
  gap: 0.25rem;
  grid-template-areas: "label" "value" "note";
  justify-items: start;
  text-align: start;
}

.usage-headline__label {
  color: var(--muted-foreground);
  font-size: 0.75rem;
  grid-area: label;
  line-height: 1rem;
}

.usage-headline__value {
  color: var(--ui-text-dimmed);
  font-size: 2.25rem;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  grid-area: value;
  letter-spacing: -0.02em;
  line-height: 2.5rem;
  transition: color 150ms ease;
  white-space: nowrap;
}

.usage-headline__value[data-unavailable] {
  font-size: 1rem;
  letter-spacing: 0;
}

.usage-headline__value-skeleton {
  grid-area: value;
  height: 2.5rem;
  width: 7rem;
}

@media (hover: hover) {
  .usage-headline__item:hover .usage-headline__value {
    color: var(--foreground);
  }
}

.usage-headline__item[aria-pressed="true"] .usage-headline__value {
  color: var(--foreground);
}

.usage-headline__item[aria-pressed="true"] .usage-headline__label {
  color: var(--foreground);
}

.usage-headline__note {
  color: var(--ui-text-dimmed);
  font-size: 0.6875rem;
  grid-area: note;
  line-height: 1rem;
  min-height: 1rem;
}

@container usage-main (width < 34rem) {
  .usage-headline {
    display: grid;
    gap: 0;
    grid-auto-rows: 1fr;
    min-height: 9.75rem;
  }

  .usage-headline__item {
    align-content: center;
    align-items: center;
    column-gap: 1rem;
    grid-template-areas: "label value" "note value";
    grid-template-columns: minmax(0, 1fr) auto;
    min-height: 3.25rem;
    padding-block: 0.5rem;
    row-gap: 0;
  }

  .usage-headline__item + .usage-headline__item {
    box-shadow: inset 0 1px 0 var(--border);
  }

  .usage-headline__label {
    font-size: 0.8125rem;
    line-height: 1.25rem;
  }

  .usage-headline__value {
    font-size: 1.5rem;
    justify-self: end;
    line-height: 2rem;
  }

  .usage-headline__value[data-unavailable] {
    font-size: 0.8125rem;
  }

  .usage-headline__value-skeleton {
    height: 2rem;
    justify-self: end;
    width: 4.5rem;
  }

  .usage-headline__note {
    min-height: 0;
  }

  .usage-headline__note:empty {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .usage-headline__value {
    transition: none;
  }
}
</style>
