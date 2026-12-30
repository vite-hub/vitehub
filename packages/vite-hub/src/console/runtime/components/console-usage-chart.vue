<script setup lang="ts">
import { LineChart } from "@vite-hub/ui";
import { computed } from "vue";

import type { ConsoleUsageChartPoint } from "./console-usage-model";
import ConsoleEmpty from "./console-empty.vue";
import { consoleUsageChartState, describeConsoleUsageChart } from "./console-usage-model";
import Icon from "./console-icon.vue";

const props = defineProps<{
  empty: string;
  format: (value: number) => string;
  from: string;
  points: ConsoleUsageChartPoint[];
  title: string;
  to: string;
  unavailable: string;
  valueLabel: string;
}>();

const state = computed(() => consoleUsageChartState(props.points));
const description = computed(() => describeConsoleUsageChart(props.points, props));
const chartPoints = computed(() => props.points.map((point, x) => ({ x, y: point.evidence === "unavailable" ? null : point.value })));
const partial = computed(() => props.points.flatMap((point, x) => point.evidence === "partial" ? [{ x, y: point.value, tone: "warning" as const }] : []));
const ticks = computed(() => [...props.points.length > 1 ? [{ x: 0, label: props.from }] : [], { x: props.points.length - 1, label: `${props.to} UTC` }]);
</script>

<template>
  <div>
    <LineChart
      v-if="state === 'data'"
      class="h-40"
      :label="title"
      :description="description"
      :series="[{ id: 'usage', label: valueLabel, points: chartPoints, area: true, color: 'var(--ui-primary)' }]"
      :markers="partial"
      :ticks="ticks"
      :format="format"
      :format-x="x => points[x]?.period ?? ''"
    >
      <template #tooltip="{ x }">
        <span class="text-muted">{{ points[x]?.period }}</span>
        <span class="font-medium text-highlighted">{{ points[x]?.display }}</span>
      </template>
    </LineChart>
    <!-- The empty chart keeps the height of the chart, so the first point moves nothing. -->
    <ConsoleEmpty
      v-else
      class="h-40"
      :title="state === 'unavailable' ? unavailable : empty"
      :description="`${from} to ${to} UTC`"
      :data-state="state"
      data-slot="usage-chart-empty"
    >
      <!-- Actions for the unavailable state, for example a switch to another metric. -->
      <template v-if="state === 'unavailable' && $slots.unavailable" #actions>
        <slot name="unavailable" />
      </template>
    </ConsoleEmpty>
    <details v-if="points.length" class="group mt-3 text-xs" data-slot="usage-chart-data">
      <summary class="inline-flex cursor-pointer items-center gap-1 rounded-md text-muted select-none hover:text-highlighted">
        <Icon name="i-lucide-chevron-right" class="size-3.5 group-open:rotate-90" aria-hidden="true" />
        Show data table
      </summary>
      <div class="mt-2 max-h-64 overflow-y-auto rounded-lg border border-default">
        <table class="w-full text-xs">
          <caption class="sr-only">{{ title }}, {{ from }} to {{ to }} UTC</caption>
          <thead class="sticky top-0 bg-default text-left text-muted">
            <tr>
              <th class="px-3 py-2 font-medium" scope="col">Period (UTC)</th>
              <th class="px-3 py-2 text-right font-medium" scope="col">{{ valueLabel }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="point in points" :key="point.start" class="border-t border-default">
              <th class="px-3 py-1.5 text-left font-normal" scope="row">{{ point.period }}</th>
              <td class="px-3 py-1.5 text-right tabular-nums" :class="point.evidence === 'complete' ? 'text-highlighted' : 'text-muted'">{{ point.display }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </div>
</template>
