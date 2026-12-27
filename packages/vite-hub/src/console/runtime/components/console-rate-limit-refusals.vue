<script setup lang="ts">
import { LineChart } from "@vite-hub/ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";

import { analyticsPeriods, isAnalyticsUnsupported, readAnalytics } from "../client/analytics";
import type { ConsoleAnalyticsRow } from "../client/analytics";
import { consoleNumber } from "../client/format";
import ConsoleSection from "./console-section.vue";
import ConsoleState from "./console-state.vue";
import { formatConsoleUsagePeriod } from "./console-usage-model";

const props = defineProps<{ name: string }>();

const rows = ref<ConsoleAnalyticsRow[]>();
const error = ref<unknown>();
let request: AbortController | undefined;

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  rows.value = undefined;
  error.value = undefined;
  const { every, since, until } = analyticsPeriods("30d", Date.now()).current;
  try {
    const read = await readAnalytics({ event: "vitehub.rate_limited", every, since, until, where: { "props.name": props.name } }, controller.signal);
    if (!controller.signal.aborted) rows.value = read;
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause;
  }
}

watch(() => props.name, () => void load(), { immediate: true });
onBeforeUnmount(() => request?.abort());

const total = computed(() => rows.value?.reduce((sum, row) => sum + row.value, 0));
const points = computed(() => rows.value?.map((row, x) => ({ x, y: row.value })) ?? []);
const stepLabel = (x: number) => {
  const time = rows.value?.[x]?.time;
  return time ? formatConsoleUsagePeriod(time, "day") : "";
};
const ticks = computed(() => {
  const last = points.value.length - 1;
  return last > 0 ? [0, last].map(x => ({ x, label: x === last ? `${stepLabel(x)} UTC` : stepLabel(x) })) : [];
});
</script>

<template>
  <ConsoleSection :level="3" title="Refusal reports" :count="total">
    <p class="text-sm text-muted">Each server process samples refusals separately. The same client can appear more than once.</p>
    <p v-if="isAnalyticsUnsupported(error)" class="text-sm text-muted">The Analytics driver of this app cannot show these events.</p>
    <ConsoleState v-else-if="error" compact :error="error" title="Could not load refusal reports" :retry="load" />
    <div v-else-if="!rows" data-slot="skeleton" aria-hidden="true" class="h-28" />
    <p v-else-if="!total" class="text-sm text-muted">No refusals were reported for this limit in the last 30 days.</p>
    <LineChart
      v-else
      class="h-28"
      label="Refusal reports by day"
      description="Days are in UTC."
      :series="[{ id: 'limited', label: 'Refusal reports', points, area: true, color: 'var(--ui-primary)', dashedFrom: points.length - 2 }]"
      :ticks="ticks"
      :format="consoleNumber"
      :format-x="stepLabel"
    />
  </ConsoleSection>
</template>
