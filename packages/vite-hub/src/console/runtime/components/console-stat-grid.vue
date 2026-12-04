<script setup lang="ts" generic="T extends ConsoleStat">
import { RollNumber } from "@vite-hub/ui";
import type { ConsoleStat } from "./console-facts";

withDefaults(
  defineProps<{
    columns?: 2 | 3 | 4 | 5;
    framed?: boolean;
    items: readonly T[];
    label?: string;
    size?: "md" | "lg";
  }>(),
  { columns: 2, framed: false, label: undefined, size: "md" },
);
defineSlots<{
  label?: (props: { item: T }) => unknown;
  value?: (props: { item: T }) => unknown;
}>();
const columnClass = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4",
  5: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5",
} as const;
</script>

<template>
  <dl
    class="grid"
    :class="[
      columnClass[columns],
      framed ? 'gap-px overflow-hidden rounded-lg border border-default bg-(--border)' : size === 'lg' ? 'gap-x-6 gap-y-4' : 'gap-x-4 gap-y-2',
    ]"
    :aria-label="label"
  >
    <div v-for="item in items" :key="item.label" class="grid min-w-0 content-start gap-1" :class="framed ? 'bg-default px-4 py-3' : ''">
      <dt class="truncate text-xs text-muted" :title="item.label">
        <slot name="label" :item="item">{{ item.label }}</slot>
      </dt>
      <!-- A key number keeps its hint on the same line, so every cell stays one row tall. -->
      <dd v-if="size === 'lg'" class="flex min-w-0 items-baseline gap-1.5">
        <span class="truncate text-2xl font-semibold tracking-[-0.015em] tabular-nums text-highlighted" :title="String(item.value)">
          <slot name="value" :item="item"><RollNumber v-if="typeof item.value === 'number'" :value="item.value" /><template v-else>{{ item.value }}</template></slot>
        </span>
        <span v-if="item.hint" class="shrink-0 text-xs text-muted">{{ item.hint }}</span>
      </dd>
      <template v-else>
        <dd class="min-w-0 truncate text-[13px] tabular-nums text-highlighted" :title="String(item.value)">
          <slot name="value" :item="item"><RollNumber v-if="typeof item.value === 'number'" :value="item.value" /><template v-else>{{ item.value }}</template></slot>
        </dd>
        <dd v-if="item.hint" class="text-xs text-pretty text-muted">{{ item.hint }}</dd>
      </template>
    </div>
  </dl>
</template>
