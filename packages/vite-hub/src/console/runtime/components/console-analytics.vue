<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { LineChart } from "@vite-hub/ui";
import { computed, onBeforeUnmount, ref, watch } from "vue";

import type { ConsoleContributedSection } from "../definitions";
import type { ConsoleAnalyticsField, ConsoleAnalyticsFilters, ConsoleAnalyticsMetric, ConsoleAnalyticsRow } from "../client/analytics";
import {
  analyticsChange,
  analyticsFilterFields,
  analyticsGroupLabel,
  analyticsMetrics,
  analyticsPeriods,
  analyticsQueryInput,
  analyticsRanges,
  hasAnalyticsEvents,
  isAnalyticsUnsupported,
  readAnalytics,
  readAnalyticsTotal,
} from "../client/analytics";
import { consoleNumber } from "../client/format";
import { consoleEmptyDocs, consoleEmptyPrompt } from "../client/prompts/empty";
import { queryChoice, querySelection, useConsoleQuery } from "../client/route-query";
import ConsoleAnalyticsRanking from "./console-analytics-ranking.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import Icon from "./console-icon.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import ConsoleTabs from "./console-tabs.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleUsageHeadline from "./console-usage-headline.vue";
import { formatConsoleUsagePeriod } from "./console-usage-model";

const props = defineProps<{
  definitionsBase: string;
  details: ConsoleContributedSection;
  sectionsBase: string;
}>();
const apiBase = props.sectionsBase.replace(/\/sections$/, "");

const state = useConsoleQuery({
  range: queryChoice(analyticsRanges, "30d"),
  metric: queryChoice(analyticsMetrics, "visitors"),
  event: querySelection(),
  path: querySelection(),
  referrer: querySelection(),
  source: querySelection(),
  campaign: querySelection(),
  country: querySelection(),
  device: querySelection(),
  browser: querySelection(),
  os: querySelection(),
});
const { event, metric, range } = state;

const filterLabels: Record<ConsoleAnalyticsField, string> = { browser: "Browser", campaign: "Campaign", country: "Country", device: "Device", os: "System", path: "Page", referrer: "Referrer", source: "UTM source" };
const filters = computed<ConsoleAnalyticsFilters>(() => Object.fromEntries(analyticsFilterFields.flatMap(field => state[field].value === undefined ? [] : [[field, state[field].value]])));
const chips = computed(() => [
  ...event.value === undefined ? [] : [{ clear: () => { event.value = undefined; }, label: "Event", value: event.value }],
  ...analyticsFilterFields.flatMap((field) => {
    const value = state[field].value;
    return value === undefined ? [] : [{ clear: () => { state[field].value = undefined; }, label: filterLabels[field], value: analyticsGroupLabel(field, value) }];
  }),
]);

const now = ref(Date.now());
const periods = computed(() => analyticsPeriods(range.value, now.value));
const rankingInput = computed(() => analyticsQueryInput(metric.value, periods.value.current, filters.value, event.value));
const eventsInput = computed(() => ({ ...analyticsQueryInput("views", periods.value.current, filters.value), event: undefined }));

type Totals = Record<ConsoleAnalyticsMetric, { current: number; previous: number | undefined }>;
const totals = ref<Totals>();
const series = ref<{ metric: ConsoleAnalyticsMetric; every: "day" | "hour"; rows: ConsoleAnalyticsRow[] }>();
const recorded = ref<boolean>();
const error = ref<unknown>();
const seriesError = ref<unknown>();
const loading = ref(true);
let totalsRequest: AbortController | undefined;
let seriesRequest: AbortController | undefined;

async function loadTotals(): Promise<void> {
  totalsRequest?.abort();
  const controller = new AbortController();
  totalsRequest = controller;
  loading.value = true;
  try {
    const { before, current, previous } = periods.value;
    const count = (name: ConsoleAnalyticsMetric, period: typeof current) => readAnalyticsTotal(analyticsQueryInput(name, period, filters.value, event.value), controller.signal);
    const olderEvents = readAnalyticsTotal({ metric: "events", ...before }, controller.signal);
    const pair = async (name: ConsoleAnalyticsMetric) => {
      const [now, earlier, older] = await Promise.all([count(name, current), count(name, previous), olderEvents]);
      return { current: now, previous: older ? earlier : undefined };
    };
    const [visitors, views, sessions] = await Promise.all([pair("visitors"), pair("views"), pair("sessions")]);
    const any = recorded.value || views.current > 0 || await hasAnalyticsEvents(controller.signal);
    if (controller.signal.aborted) return;
    totals.value = { sessions, views, visitors };
    recorded.value = any;
    error.value = undefined;
  } catch (cause) {
    if (controller.signal.aborted) return;
    error.value = cause;
  }
  loading.value = false;
}

async function loadSeries(): Promise<void> {
  seriesRequest?.abort();
  const controller = new AbortController();
  seriesRequest = controller;
  const shown = metric.value;
  const { every } = periods.value.current;
  try {
    const rows = await readAnalytics({ ...rankingInput.value, every }, controller.signal);
    if (controller.signal.aborted) return;
    series.value = { every, metric: shown, rows };
    seriesError.value = undefined;
  } catch (cause) {
    if (controller.signal.aborted) return;
    series.value = undefined;
    seriesError.value = cause;
  }
}

watch(() => JSON.stringify([periods.value, filters.value, event.value]), () => void loadTotals(), { immediate: true });
watch(() => JSON.stringify([periods.value, rankingInput.value]), () => void loadSeries(), { immediate: true });
onBeforeUnmount(() => {
  totalsRequest?.abort();
  seriesRequest?.abort();
});

function refresh(): void {
  now.value = Date.now();
}

const rangeWords = { __proto__: null, "24h": "24 hours", "7d": "7 days", "30d": "30 days", "90d": "90 days" };
const rangeItems = analyticsRanges.map(value => ({ label: value, value }));
const metricLabels = computed<Record<ConsoleAnalyticsMetric, string>>(() => ({ sessions: "Sessions", views: event.value === undefined || event.value === "pageview" ? "Page views" : "Events", visitors: "Visitors" }));
const headline = computed(() => totals.value && analyticsMetrics.map((value) => {
  const { current, previous } = totals.value![value];
  const change = analyticsChange(current, previous);
  return { count: current, label: metricLabels.value[value], note: change ? `${change} from the ${rangeWords[range.value]} before` : "", text: consoleNumber(current), value };
}));

const points = computed(() => series.value?.rows.map((row, x) => ({ x, y: row.value })) ?? []);
const stepLabel = (x: number) => {
  const time = series.value?.rows[x]?.time;
  return time ? formatConsoleUsagePeriod(time, series.value!.every) : "";
};
const ticks = computed(() => {
  const last = points.value.length - 1;
  return last > 0 ? [0, Math.round(last / 2), last].map(x => ({ x, label: x === last ? `${stepLabel(x)} UTC` : stepLabel(x) })) : [];
});
const chartLabel = computed(() => series.value ? `${metricLabels.value[series.value.metric]} by ${series.value.every}` : "");

function pick(field: ConsoleAnalyticsField | "name", value: string): void {
  if (field === "name") event.value = value;
  else state[field].value = value;
}
</script>

<template>
  <ConsoleSearch :agents-base="`${apiBase}/agents`" :definitions-base="definitionsBase" :kv-base="`${apiBase}/kv`" :search-base="`${apiBase}/search`" :sections-base="sectionsBase" />
  <ConsoleDashboardPanel id="console-analytics">
    <template #header>
      <ConsolePageHeader :title="details.label" :toggle="false">
        <template #right>
          <ConsoleTabs v-model="range" :items="rangeItems" segmented size="xs" aria-label="Period" />
          <ConsoleTooltip text="Refresh analytics">
            <Button aria-label="Refresh analytics" data-variant="ghost" data-size="sm" data-square :disabled="loading" :aria-busy="loading || undefined" @click="refresh"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </template>
      </ConsolePageHeader>
    </template>
    <template #body>
      <ConsoleState v-if="error && !totals" :error="error" title="Could not load analytics" :retry="refresh" />
      <ConsoleState
        v-else-if="recorded === false"
        icon="i-vitehub-analytics"
        title="No events yet"
        description="Open a page of the app, or record an event with `analytics.track()`."
        :docs="consoleEmptyDocs('analytics')"
        :prompt="consoleEmptyPrompt('analytics')"
      />
      <main v-else class="vitehub-console-page @container/usage-main grid content-start gap-7">
        <ConsoleState v-if="error" compact :error="error" title="Could not load analytics" :retry="refresh" />
        <div v-if="chips.length" class="flex flex-wrap gap-1.5" role="group" aria-label="Filters">
          <Button v-for="chip in chips" :key="chip.label" data-variant="outline" data-size="xs" :aria-label="`Remove the filter ${chip.label} ${chip.value}`" @click="chip.clear">
            <span data-slot="label"><span class="text-muted">{{ chip.label }}</span> {{ chip.value }}</span>
            <Icon name="i-lucide-x" data-slot="trailingIcon" />
          </Button>
        </div>
        <ConsoleUsageHeadline v-model="metric" :items="headline" label="Analytics" />
        <LineChart
          v-if="points.length"
          class="h-52"
          :label="chartLabel"
          :description="details.view.notice"
          :series="[{ id: 'metric', label: metricLabels[series!.metric], points, area: true, color: 'var(--ui-primary)', dashedFrom: points.length - 2 }]"
          :ticks="ticks"
          :format="consoleNumber"
          :format-x="stepLabel"
        />
        <div v-else-if="seriesError" class="grid h-52 content-center">
          <p v-if="isAnalyticsUnsupported(seriesError)" class="text-center text-sm text-muted">The driver of this app cannot show this metric over time.</p>
          <ConsoleState v-else compact :error="seriesError" title="Could not load the chart" :retry="loadSeries" />
        </div>
        <div v-else data-slot="skeleton" aria-hidden="true" class="h-52" />
        <div class="grid gap-x-10 gap-y-7 @3xl/usage-main:grid-cols-2">
          <ConsoleAnalyticsRanking title="Pages" :fields="[{ label: 'Page', value: 'path' }]" :input="rankingInput" :value-label="metricLabels[metric]" @pick="pick" />
          <ConsoleAnalyticsRanking title="Sources" :fields="[{ label: 'Referrer', value: 'referrer' }, { label: 'UTM source', value: 'source' }, { label: 'Campaign', value: 'campaign' }]" :input="rankingInput" :value-label="metricLabels[metric]" @pick="pick" />
          <ConsoleAnalyticsRanking title="Events" :fields="[{ label: 'Event', value: 'name' }]" :input="eventsInput" value-label="Events" @pick="pick" />
          <ConsoleAnalyticsRanking title="Visitors" :fields="[{ label: 'Country', value: 'country' }, { label: 'Device', value: 'device' }, { label: 'Browser', value: 'browser' }, { label: 'System', value: 'os' }]" :input="rankingInput" :value-label="metricLabels[metric]" @pick="pick" />
        </div>
        <p class="text-xs text-pretty text-dimmed">{{ details.view.notice }}</p>
      </main>
    </template>
  </ConsoleDashboardPanel>
</template>
