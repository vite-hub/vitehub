<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { useMediaQuery } from "@vueuse/core";
import { consoleNumber } from "../client/format";
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import * as v from "valibot";

import { useRoute, useRouter } from "vue-router";
import { encodeAgentRouteParam, resolveConsoleRouteName, routableAgentName } from "../console-route";
import { requestConsole, requestConsoleUsage } from "../client/request";
import ConsoleEmpty from "./console-empty.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleState from "./console-state.vue";
import ConsoleUsageChart from "./console-usage-chart.vue";
import ConsoleUsageHeadline from "./console-usage-headline.vue";
import ConsoleUsageModelDetail from "./console-usage-model-detail.vue";
import ConsoleUsageShareBar from "./console-usage-share-bar.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import {
  consoleUsageAgentOverview,
  consoleUsageCacheHitRate,
  consoleUsageMetricValue,
  consoleUsageModelShare,
  consoleUsageChartPoint,
  consoleUsageTokenSegments,
  formatConsoleUsageCost as formatCost,
  formatConsoleUsageCostEvidence as formatCostEvidence,
  formatConsoleUsageDateTime as formatDateTime,
  formatConsoleUsagePeriod as formatPeriod,
  formatConsoleUsageShare,
  formatConsoleUsageTimestamp as formatTimestamp,
  formatConsoleUsageTokenEvidence as formatTokenEvidence,
  formatConsoleUsageTokens as formatTokens,
  formatConsoleUsageValue,
  sortConsoleUsageModels,
  type ConsoleUsageChartPoint,
  type ConsoleUsageMetric as UsageMetric,
} from "./console-usage-model";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleBadge from "./console-badge.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

type UsageBreakdown = "model" | "time";
type UsageSection = "overview" | "sessions" | "accounts";
type UsageWindow = "24h" | "7d" | "14d" | "30d" | "90d";
const usageTotalsEntries = {
  cacheWriteTokens: v.number(),
  cacheWriteTokensAvailable: v.boolean(),
  cachedInputTokens: v.number(),
  cachedInputTokensAvailable: v.boolean(),
  costAvailable: v.boolean(),
  costEstimated: v.boolean(),
  costUsd: v.string(),
  averageCostUsd: v.optional(v.string()),
  pricedInvocations: v.number(),
  inputTokens: v.number(),
  inputTokensAvailable: v.boolean(),
  invocations: v.number(),
  invocationsAvailable: v.boolean(),
  outputTokens: v.number(),
  outputTokensAvailable: v.boolean(),
  reasoningTokens: v.number(),
  reasoningTokensAvailable: v.boolean(),
  totalTokens: v.number(),
  totalTokensAvailable: v.boolean(),
};
const usageTotalsSchema = v.object(usageTotalsEntries);
const usageModelSchema = v.object({ ...usageTotalsEntries, model: v.string() });
const usageBucketSchema = v.object({
  ...usageTotalsEntries,
  models: v.array(usageModelSchema),
  start: v.string(),
});
const usageRunSchema = v.object({
  id: v.string(),
  agent: v.string(),
  status: v.string(),
  at: v.string(),
  usage: v.optional(
    v.object({
      model: v.optional(v.string()),
      totalTokens: v.optional(v.number()),
      cost: v.optional(v.object({ usd: v.string(), estimated: v.boolean(), source: v.string() })),
    }),
  ),
});
const usageSessionSchema = v.object({
  id: v.string(),
  agent: v.string(),
  title: v.optional(v.string()),
  status: v.picklist(["completed", "failed", "cancelled"]),
  at: v.string(),
  models: v.array(v.string()),
  partial: v.boolean(),
  totals: usageTotalsSchema,
});
const providerStatusSchema = v.object({
  agents: v.array(
    v.object({
      agent: v.string(),
      provider: v.optional(v.string()),
      account: v.optional(v.object({ id: v.string(), kind: v.picklist(["credential", "account"]) })),
      readiness: v.picklist(["ready", "unavailable", "unknown", "unsupported"]),
      checkedAt: v.string(),
      stale: v.boolean(),
      reason: v.optional(v.string()),
      modelCompatibility: v.optional(v.object({
        status: v.picklist(["ready", "unavailable", "unknown", "unsupported"]),
        reason: v.optional(v.string()),
      })),
      workspaceCapacity: v.optional(v.object({
        status: v.picklist(["ready", "unavailable", "unknown", "unsupported"]),
        reason: v.optional(v.string()),
      })),
      installed: v.optional(v.boolean()),
      authenticated: v.optional(v.boolean()),
      usageLimits: v.optional(
        v.object({
          checkedAt: v.string(),
          windows: v.array(
            v.object({
              id: v.string(),
              label: v.string(),
              usedPercent: v.number(),
              resetsAt: v.optional(v.string()),
            }),
          ),
          unavailable: v.optional(v.object({ reason: v.string() })),
        }),
      ),
    }),
  ),
});
const usageSummarySchema = v.object({
  available: v.boolean(),
  costSupported: v.boolean(),
  agents: v.array(v.object({ ...usageTotalsEntries, agent: v.string(), errors: v.optional(v.number()), models: v.optional(v.array(v.string())) })),
  sessions: v.array(usageSessionSchema),
  sessionCount: v.number(),
  runs: v.array(usageRunSchema),
  expensive: v.array(usageRunSchema),
  cursor: v.optional(v.string()),
  buckets: v.array(usageBucketSchema),
  costAvailable: v.boolean(),
  from: v.string(),
  generatedAt: v.string(),
  models: v.array(usageModelSchema),
  partial: v.boolean(),
  resolution: v.picklist(["day", "hour"]),
  to: v.string(),
  totals: usageTotalsSchema,
});
type UsageTotals = v.InferOutput<typeof usageTotalsSchema>;
type UsageSummary = v.InferOutput<typeof usageSummarySchema>;

const route = useRoute();
const router = useRouter();
const props = defineProps<{ base: string }>();
const emit = defineEmits<{ "open-sessions": [] }>();
function setFilter(key: string, value: string) {
  void router.replace({ query: { ...route.query, [key]: value || undefined } });
}
const window = computed<UsageWindow>({
  get: () => {
    const parsed = v.safeParse(v.picklist(["24h", "7d", "14d", "30d", "90d"]), route.query.window);
    return parsed.success ? parsed.output : "30d";
  },
  set: value => setFilter("window", value),
});
const section = computed<UsageSection>({
  get: () => {
    const parsed = v.safeParse(v.picklist(["overview", "sessions", "accounts"]), route.query.section);
    return parsed.success ? parsed.output : "overview";
  },
  set: value => setFilter("section", value === "overview" ? "" : value),
});
const metric = computed<UsageMetric>({
  get: () => {
    const parsed = v.safeParse(v.picklist(["cost", "sessions", "tokens"]), route.query.metric);
    const requested = parsed.success ? parsed.output : costSupported.value ? "cost" : "tokens";
    return requested === "cost" && !costSupported.value ? "tokens" : requested;
  },
  set: value => setFilter("metric", value),
});
const breakdown = computed<UsageBreakdown>({
  get: () => {
    const parsed = v.safeParse(v.picklist(["model", "time"]), route.query.breakdown);
    return parsed.success ? parsed.output : "model";
  },
  set: value => setFilter("breakdown", value === "model" ? "" : value),
});
const sections = [
  { label: "Overview", value: "overview", slot: "overview" as const },
  { label: "Sessions", value: "sessions", slot: "sessions" as const },
  { label: "Accounts", value: "accounts", slot: "accounts" as const },
];
const summary = ref<UsageSummary>();
const summaryWindow = ref<UsageWindow>(window.value);
const keptSummary = ref(false);
const loading = ref(true);
const error = ref<unknown>();
const agent = computed(() => typeof route.query.agent === "string" ? route.query.agent : undefined);
const selectedAgent = computed({
  get: () => agent.value !== undefined ? `agent:${agent.value}` : "all",
  set: (value: string) => void router.replace({ query: { ...route.query, agent: value.startsWith("agent:") ? value.slice(6) : undefined } }),
});
const status = computed({
  get: () => {
    const parsed = v.safeParse(v.picklist(["completed", "failed", "cancelled"]), route.query.status);
    return parsed.success ? parsed.output : "all";
  },
  set: (value: string) => setFilter("status", value === "all" ? "" : value),
});
const search = computed(() => String(route.query.search || "").trim());
const activeFilters = computed(() => [agent.value !== undefined, search.value, status.value !== "all"].filter(Boolean).length);
const filtered = computed(() => activeFilters.value > 0);
const narrow = useMediaQuery("(max-width: 64rem)");
const filtersOpen = ref(false);
const emptyState = computed(() =>
  filtered.value
    ? {
        "data-usage-empty": "no-match",
        icon: "i-lucide-search-x",
        title: "No sessions match these filters",
        description: `Checked the last ${windowLabels[window.value]}.`,
        actions: [{ label: "Clear filters", icon: "i-lucide-x", color: "neutral" as const, variant: "outline" as const, onClick: clearFilters }],
      }
    : {
        icon: "i-lucide-inbox",
        title: "No sessions in this period",
        description: "Finished Agent sessions appear here.",
      },
);
function clearFilters() {
  clearTimeout(searchTimer);
  searchInput.value = "";
  const { agent: _agent, search: _search, status: _status, ...query } = route.query;
  void router.replace({ query });
}
const searchInput = ref(search.value);
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(search, value => { searchInput.value = value; });
watch(searchInput, value => {
  clearTimeout(searchTimer);
  if (value.trim() === search.value) return;
  searchTimer = setTimeout(() => setFilter("search", value.trim()), 250);
});
const statusOptions = [
  { label: "All statuses", value: "all" },
  { label: "Completed", value: "completed" },
  { label: "Failed", value: "failed" },
  { label: "Cancelled", value: "cancelled" },
];
const statusIcons = { completed: "i-lucide-check", failed: "i-lucide-x", cancelled: "i-lucide-ban" };
const statusLabels = { completed: "Completed", failed: "Failed", cancelled: "Cancelled" };
const statuses = ref<v.InferOutput<typeof providerStatusSchema>["agents"]>([]);
const accounts = computed(() => {
  const groups = new Map<string, (typeof statuses.value)[number] & { agents: string[] }>();
  for (const status of statuses.value) {
    const id = status.account ? `${status.provider}:${status.account.id}` : `agent:${status.agent}`;
    const previous = groups.get(id);
    const current = !previous || status.readiness === "unavailable" || (status.readiness === previous.readiness && status.checkedAt > previous.checkedAt) ? status : previous;
    groups.set(id, { ...current, agents: [...(previous?.agents || []), status.agent] });
  }
  return [...groups.values()].filter(status => agent.value === undefined || status.agents.includes(agent.value));
});
const statusError = ref<string>();
const runCursor = ref<string>();
const previousCursors = ref<Array<string | undefined>>([]);
const costSupported = computed(() => summary.value?.costSupported === true);
const totals = computed(() => {
  const value = summary.value;
  if (!value) return [];
  const items = [
    { label: "Sessions", text: `${consoleNumber(value.sessionCount)}${value.totals.invocationsAvailable ? "" : " recorded"}` },
    { label: "Tokens", text: formatTokenEvidence(value.totals.totalTokens, value.totals.totalTokensAvailable) },
  ];
  if (costSupported.value) {
    items.push(
      { label: "Cost", text: formatCostEvidence(value.totals.costUsd, value.totals.costEstimated, value.totals.costAvailable) },
      { label: "Average per priced session", text: value.totals.averageCostUsd === undefined ? "Unavailable" : formatCost(value.totals.averageCostUsd, value.totals.costEstimated) },
    );
  }
  return items.map(({ label, text }) => ({
    label,
    note: text.endsWith(" recorded") ? "recorded" : undefined,
    value: text.replace(/ recorded$/, ""),
  }));
});
const agentOptions = computed(() => [
  { label: "All agents", value: "all" },
  ...[
    ...new Set([
      ...statuses.value.map((status) => status.agent),
      ...(summary.value?.agents.map((item) => item.agent) ?? []),
    ]),
  ]
    .filter(Boolean)
    .sort()
    .map((value) => ({ label: value, value: `agent:${value}` })),
]);
function runRoute(run: { id: string; agent: string }) {
  if (!routableAgentName(run.agent)) return { name: resolveConsoleRouteName(route.name, "vitehub-console-agents"), query: { invocation: run.id } };
  try {
    return { name: resolveConsoleRouteName(route.name, "vitehub-console-invocation"), params: { agent: encodeAgentRouteParam(run.agent), invocation: run.id } };
  } catch { return undefined; }
}

const historyHeading = useTemplateRef<HTMLElement>("historyHeading");
async function showHistoryPage(page: Promise<void>): Promise<void> {
  await page;
  if (error.value) return;
  await nextTick();
  historyHeading.value?.scrollIntoView({ block: "start" });
  historyHeading.value?.focus({ preventScroll: true });
}
function nextRuns() {
  if (loading.value || !summary.value?.cursor) return;
  void showHistoryPage(loadPage({ cursor: summary.value.cursor, previous: [...previousCursors.value, runCursor.value] }));
}
function previousRuns() {
  if (loading.value || !previousCursors.value.length) return;
  void showHistoryPage(loadPage({ cursor: previousCursors.value.at(-1), previous: previousCursors.value.slice(0, -1) }));
}

let request: AbortController | undefined;

const windowOptions: Array<{ label: string; value: UsageWindow }> = [
  { label: "7 days", value: "7d" },
  { label: "14 days", value: "14d" },
  { label: "30 days", value: "30d" },
];
const windowLabels: Record<UsageWindow, string> = { "24h": "24 hours", "7d": "7 days", "14d": "14 days", "30d": "30 days", "90d": "90 days" };
const spendLabel = computed(() => summary.value?.totals.costEstimated === false ? "Spend" : "Est. spend");
const metricOptions = computed<Array<{ label: string; value: UsageMetric }>>(() => [
  { label: "Sessions", value: "sessions" },
  { label: "Tokens", value: "tokens" },
  ...(costSupported.value ? [{ label: spendLabel.value, value: "cost" as const }] : []),
]);
const headline = computed(() => {
  const value = summary.value;
  if (!value) return [];
  return metricOptions.value.map((option) => {
    const text = option.value === "sessions"
      ? `${consoleNumber(value.sessionCount)}${value.totals.invocationsAvailable ? "" : " recorded"}`
      : formatConsoleUsageValue(value.totals, option.value).replace(/^~/, "");
    const recorded = text.endsWith(" recorded");
    const estimated = option.value === "cost" && value.totals.costEstimated && text !== "Unavailable";
    return {
      ...option,
      count: option.value === "sessions" ? value.sessionCount : consoleUsageMetricValue(value.totals, option.value),
      note: [recorded ? "recorded" : "", estimated ? "models.dev prices" : ""].filter(Boolean).join(" · "),
      text: text.replace(/ recorded$/, ""),
    };
  });
});
const shareColors = [100, 72, 52, 36, 24, 16].map(percent => `color-mix(in oklab, var(--foreground) ${percent}%, var(--background))`);
const modelSegments = computed(() => breakdownModels.value
  .map((model, index) => ({ color: shareColors[Math.min(index, shareColors.length - 1)]!, key: model.model, label: model.model, value: consoleUsageMetricValue(model, metric.value) }))
  .filter(segment => segment.value > 0));
const updatedAt = computed(() => summary.value ? formatTimestamp(summary.value.generatedAt) : undefined);
const agentOverview = computed(() => consoleUsageAgentOverview(summary.value?.agents ?? [], summary.value?.sessions ?? []));
const agentRows = computed(() => (summary.value?.agents ?? []).map(row => ({ agent: row.agent, count: row.invocations })));
const breakdownOptions = computed<Array<{ label: string; value: UsageBreakdown }>>(() => [
  { label: "Model", value: "model" },
  { label: summary.value?.resolution === "hour" ? "Hour" : "Day", value: "time" },
]);
const chartPoints = computed<ConsoleUsageChartPoint[]>(() =>
  (summary.value?.buckets ?? []).map(bucket =>
    consoleUsageChartPoint(bucket.start, bucket, metric.value, summary.value?.resolution ?? "day")),
);
const partialChart = computed(() => chartPoints.value.some(point => point.evidence === "partial"));
const chartTitle = computed(() => `${summary.value?.resolution === "hour" ? "Hourly" : "Daily"} ${metric.value === "cost" ? "spend" : metric.value}`);
const tokenEvidence = computed(() => Boolean(summary.value && (summary.value.totals.totalTokensAvailable || summary.value.totals.totalTokens > 0)));
const breakdownBuckets = computed(() =>
  (summary.value?.buckets ?? [])
    .filter(
      (bucket) =>
        bucket.invocations > 0 || bucket.totalTokens > 0 || (Number(bucket.costUsd) || 0) > 0,
    )
    .toReversed(),
);
const breakdownModels = computed(() => sortConsoleUsageModels(summary.value?.models ?? [], metric.value));
const breakdownPeak = computed(() =>
  Math.max(0, ...breakdownModels.value.map(model => consoleUsageMetricValue(model, metric.value))),
);
const tokenTypeStats = computed(() => {
  const totals = summary.value?.totals;
  if (!totals) return [];
  return [
    { label: "Input", note: "Including cache", value: totals.inputTokens, available: totals.inputTokensAvailable },
    { label: "Cached input", value: totals.cachedInputTokens, available: totals.cachedInputTokensAvailable },
    { label: "Cache writes", value: totals.cacheWriteTokens, available: totals.cacheWriteTokensAvailable },
    { label: "Output", value: totals.outputTokens, available: totals.outputTokensAvailable },
    { label: "Reasoning", note: "Included in output", value: totals.reasoningTokens, available: totals.reasoningTokensAvailable },
  ];
});
const averageRows = computed(() => [
  ...(summary.value?.agents ?? []).map(row => ({ ...row, key: `agent:${row.agent}`, kind: "Agent", label: row.agent || "Unknown agent" })),
  ...(summary.value?.models ?? []).map(row => ({ ...row, key: `model:${row.model}`, kind: "Model", label: row.model })),
]);
const tokenSegments = computed(() => summary.value ? consoleUsageTokenSegments(summary.value.totals) : undefined);
const cacheHitRate = computed(() => summary.value ? consoleUsageCacheHitRate(summary.value.totals) : null);
const selectedModelName = ref<string>();
const selectedModel = computed(() =>
  summary.value?.models.find(model => model.model === selectedModelName.value),
);
const modelDetailOpen = computed({
  get: () => selectedModel.value !== undefined,
  set: (open: boolean) => { if (!open) selectedModelName.value = undefined; },
});

function modelShare(model: (typeof breakdownModels.value)[number]): string {
  return summary.value ? formatConsoleUsageShare(consoleUsageModelShare(model, summary.value.totals, metric.value)) : "—";
}

function modelBarWidth(model: (typeof breakdownModels.value)[number]): string {
  const recorded = consoleUsageMetricValue(model, metric.value);
  return recorded > 0 && breakdownPeak.value > 0 ? `max(0.5rem, ${(recorded / breakdownPeak.value) * 100}%)` : "0";
}

function formatValue(totals: UsageTotals): string {
  return formatConsoleUsageValue(totals, metric.value);
}

function formatMetricNumber(value: number): string {
  if (metric.value === "sessions") return value.toLocaleString("en");
  return metric.value === "cost" ? formatCost(String(value)) : formatTokens(value);
}

function errorMessage(value: unknown): string | undefined {
  return value instanceof Error ? value.message : value ? "Usage could not be loaded." : undefined;
}

async function load(): Promise<void> {
  return loadPage({ cursor: runCursor.value, previous: previousCursors.value });
}

async function refresh(): Promise<void> {
  return loadPage({ cursor: undefined, previous: [] });
}

async function loadPage(page: { cursor: string | undefined; previous: Array<string | undefined> }): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = undefined;
  const requestedWindow = window.value;
  try {
    const result = v.parse(
      usageSummarySchema,
      await requestConsoleUsage(props.base, {
        query: {
          window: requestedWindow,
          ...(agent.value !== undefined ? { agent: agent.value } : {}),
          ...(status.value !== "all" ? { status: status.value } : {}),
          ...(search.value ? { search: search.value } : {}),
          ...(page.cursor ? { cursor: page.cursor } : {}),
        },
        signal: controller.signal,
      }),
    );
    if (request !== controller) return;
    summary.value = result;
    summaryWindow.value = requestedWindow;
    keptSummary.value = false;
    runCursor.value = page.cursor;
    previousCursors.value = page.previous;
    error.value = undefined;
  } catch (value) {
    if (value instanceof Object && "name" in value && value.name === "AbortError") return;
    if (request === controller) {
      error.value = value;
      if (keptSummary.value) summary.value = undefined;
      keptSummary.value = false;
    }
  } finally {
    if (request === controller) {
      request = undefined;
      loading.value = false;
    }
  }
}

async function loadStatus(): Promise<void> {
  try {
    const result = v.parse(
      providerStatusSchema,
      await requestConsole(props.base.replace(/\/usage$/, "/status")),
    );
    statuses.value = result.agents;
    statusError.value = undefined;
  } catch (error) {
    statusError.value = errorMessage(error);
  }
}
watch(
  [() => props.base, window, agent, status, search],
  ([base], previous) => {
    runCursor.value = undefined;
    previousCursors.value = [];
    if (base !== previous?.[0]) summary.value = undefined;
    keptSummary.value = Boolean(summary.value);
    selectedModelName.value = undefined;
    void load();
  },
  { immediate: true },
);
watch(() => props.base, () => { void loadStatus(); }, { immediate: true });
onBeforeUnmount(() => { request?.abort(); clearTimeout(searchTimer); });
</script>

<template>
  <ConsoleDashboardPanel id="console-usage" body-class="flex flex-col flex-1 min-h-0 overflow-hidden p-0 sm:p-0 gap-0 sm:gap-0">
    <template #header>
      <ConsolePageHeader title="Usage" :toggle="false">
        <template #right>
          <span v-if="updatedAt && !keptSummary" class="hidden text-xs text-dimmed tabular-nums sm:inline">Updated {{ updatedAt }}</span>
          <Button class="md:hidden" aria-label="Open agent sessions" data-variant="ghost" data-size="sm" data-compact @click="emit('open-sessions')"><Icon name="i-lucide-list" data-slot="leadingIcon" /><span data-slot="label">Sessions</span></Button>
          <ConsoleTooltip text="Refresh usage">
            <Button aria-label="Refresh usage" data-variant="ghost" data-size="sm" data-square :disabled="loading" :aria-busy="loading || undefined" @click="refresh(); loadStatus();"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </template>
      </ConsolePageHeader>
    </template>
    <template #body>
      <div class="usage-page">
        <main class="vitehub-console-page usage-page__main" :aria-busy="loading">
          <div class="usage-page__controls">
            <nav class="usage-toggles" aria-label="Usage sections">
              <button v-for="item in sections" :key="item.value" type="button" :data-tab="item.value" :aria-current="section === item.value ? 'page' : undefined" @click="section = item.value as UsageSection">{{ item.label }}</button>
            </nav>
            <span class="usage-toggles__divider" aria-hidden="true" />
            <div class="usage-toggles" role="group" aria-label="Usage period">
              <button v-for="option in windowOptions" :key="option.value" type="button" :aria-pressed="window === option.value" @click="window = option.value">{{ option.label }}</button>
            </div>
            <Button class="usage-page__filters-toggle" data-variant="ghost" data-size="sm" aria-controls="usage-filters" :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen"><Icon name="i-lucide-list-filter" data-slot="leadingIcon" /><span data-slot="label">Filters</span><ConsoleBadge v-if="filtered" size="sm" :label="activeFilters" /></Button>
          </div>
          <div id="usage-filters-narrow" class="contents" />
          <ConsoleState v-if="error" compact :error="error" title="Could not load usage" :retry="load" />
          <p v-if="summary?.partial && !keptSummary" class="flex items-start gap-2 text-xs text-muted" role="status">
            <Icon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            Some usage is unavailable. Totals include only what was recorded.
          </p>
          <ConsoleUsageHeadline v-if="loading && (!summary || (keptSummary && (section === 'sessions' || !summary.available)))" />

          <template v-if="section === 'overview'">
            <ConsoleEmpty v-if="summary && !keptSummary && !summary.available && summary.totals.invocationsAvailable" v-bind="emptyState" variant="naked" />
            <template v-if="summary?.available">
              <ConsoleUsageHeadline v-model="metric" :items="headline" />
              <p class="usage-page__caption">
                <span v-if="keptSummary">Previous results · </span>{{ windowLabels[summaryWindow] }} · {{ formatPeriod(summary.from, summary.resolution) }} to {{ formatPeriod(summary.to, summary.resolution) }} UTC
                <span v-if="partialChart && !keptSummary" class="ms-2 inline-flex items-center gap-1.5 text-default">
                  <span class="size-1.5 rounded-full bg-warning" aria-hidden="true" /> Partial points
                </span>
              </p>
            </template>

            <template v-if="summary?.available && !keptSummary">
              <section v-if="metric !== 'sessions' && modelSegments.length > 1" aria-label="Share by model" class="usage-share">
                <div role="img" :aria-label="`Share of ${metric === 'cost' ? 'spend' : metric} by model: ${breakdownModels.map(model => `${model.model} ${modelShare(model)}`).join(', ')}`" class="usage-share__bar">
                  <span v-for="segment in modelSegments" :key="segment.key" :style="{ '--share-value': segment.value, '--share-color': segment.color }" :title="`${segment.label} · ${formatMetricNumber(segment.value)}`" />
                </div>
              </section>

              <ConsoleUsageChart
                :points="chartPoints"
                :format="formatMetricNumber"
                :title="chartTitle"
                :value-label="metric === 'cost' ? spendLabel : metric === 'sessions' ? 'Sessions' : 'Tokens'"
                :empty="`No recorded ${metric === 'cost' ? 'spend' : metric} for this period`"
                :unavailable="metric === 'cost' ? 'Spend is unavailable for this period' : 'Usage is unavailable for this period'"
                :from="formatPeriod(summary.from, summary.resolution)"
                :to="formatPeriod(summary.to, summary.resolution)"
              >
                <template #unavailable>
                  <Button v-if="metric === 'cost' && tokenEvidence" data-variant="outline" data-size="xs" @click="metric = 'tokens'"><span data-slot="label">Show tokens</span></Button>
                </template>
              </ConsoleUsageChart>

              <section class="usage-ranked" aria-labelledby="usage-ranked-heading">
                <header>
                  <h2 id="usage-ranked-heading">{{ breakdown === "model" ? "Models" : summary.resolution === "hour" ? "Hours" : "Days" }}</h2>
                  <div class="usage-toggles usage-toggles--small" role="group" aria-label="Usage breakdown">
                    <button v-for="option in breakdownOptions" :key="option.value" type="button" :aria-pressed="breakdown === option.value" @click="breakdown = option.value">{{ option.label }}</button>
                  </div>
                </header>
                <ol v-if="breakdown === 'model' && summary.models.length" data-slot="usage-model-breakdown">
                  <li class="usage-ranked__head" aria-hidden="true">
                    <span /><span>Model</span><span>Sessions</span><span>{{ metric === "sessions" ? "Tokens" : metricOptions.find(option => option.value === metric)?.label }}</span><span v-if="metric !== 'sessions'">Share</span>
                  </li>
                  <li v-for="(model, index) in breakdownModels" :key="model.model">
                    <span class="usage-ranked__rank">{{ index + 1 }}</span>
                    <span class="usage-ranked__name">
                      <button type="button" :aria-label="`${model.model} usage details`" @click="selectedModelName = model.model">{{ model.model }}</button>
                      <span aria-hidden="true" class="usage-ranked__bar" :style="{ width: modelBarWidth(model) }" />
                    </span>
                    <span>{{ formatTokenEvidence(model.invocations, model.invocationsAvailable) }}</span>
                    <span class="text-highlighted">{{ metric === "sessions" ? formatTokenEvidence(model.totalTokens, model.totalTokensAvailable) : formatValue(model).replace(/^~/, "") }}</span>
                    <span v-if="metric !== 'sessions'">{{ modelShare(model) }}</span>
                  </li>
                </ol>
                <ol v-else-if="breakdown === 'time' && summary.buckets.length">
                  <li class="usage-ranked__head" aria-hidden="true">
                    <span /><span>{{ summary.resolution === "hour" ? "Hour (UTC)" : "Day (UTC)" }}</span><span>Sessions</span><span>Tokens</span><span>{{ costSupported ? spendLabel : "" }}</span>
                  </li>
                  <li v-for="bucket in breakdownBuckets" :key="bucket.start">
                    <span class="usage-ranked__rank" />
                    <span class="usage-ranked__name">{{ formatPeriod(bucket.start, summary.resolution) }}</span>
                    <span>{{ formatTokenEvidence(bucket.invocations, bucket.invocationsAvailable) }}</span>
                    <span class="text-highlighted">{{ formatTokenEvidence(bucket.totalTokens, bucket.totalTokensAvailable) }}</span>
                    <span>{{ costSupported ? formatCostEvidence(bucket.costUsd, bucket.costEstimated, bucket.costAvailable) : "" }}</span>
                  </li>
                </ol>
              </section>

              <section v-if="agentOverview.length" class="shrink-0 overflow-x-auto" aria-labelledby="usage-agents-heading">
                <h2 id="usage-agents-heading" class="mb-3 text-sm font-semibold">Agents</h2>
                <table class="w-full min-w-2xl table-fixed text-xs" data-slot="agents-overview">
                  <thead class="text-left text-dimmed">
                    <tr>
                      <th class="h-9 w-1/5 px-3 font-medium" scope="col">Agent</th>
                      <th class="h-9 w-1/4 px-3 font-medium" scope="col">Models</th>
                      <th class="h-9 px-3 text-right font-medium" scope="col">Sessions</th>
                      <th class="h-9 px-3 text-right font-medium" scope="col">Input</th>
                      <th class="h-9 px-3 text-right font-medium" scope="col">Output</th>
                      <th class="h-9 px-3 text-right font-medium" scope="col">Cached</th>
                      <th class="h-9 px-3 text-right font-medium" scope="col">Errors</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in agentOverview" :key="row.agent" class="border-t border-default hover:bg-elevated/40">
                      <td class="px-3 py-2.5 align-top font-medium text-highlighted"><span class="block truncate" :title="row.agent">{{ row.agent || 'Unknown agent' }}</span></td>
                      <td class="px-3 py-2.5 align-top text-muted"><span class="block truncate" :title="row.models.join(', ')">{{ row.models.length ? row.models.join(', ') : 'Unavailable' }}</span></td>
                      <td class="px-3 py-2.5 text-right align-top tabular-nums">{{ formatTokenEvidence(row.invocations, row.invocationsAvailable) }}</td>
                      <td class="px-3 py-2.5 text-right align-top tabular-nums">{{ formatTokenEvidence(row.inputTokens, row.inputTokensAvailable) }}</td>
                      <td class="px-3 py-2.5 text-right align-top tabular-nums">{{ formatTokenEvidence(row.outputTokens, row.outputTokensAvailable) }}</td>
                      <td class="px-3 py-2.5 text-right align-top tabular-nums">{{ formatTokenEvidence(row.cachedInputTokens, row.cachedInputTokensAvailable) }}</td>
                      <td class="px-3 py-2.5 text-right align-top tabular-nums" :class="row.errors ? 'text-error' : 'text-muted'">{{ row.errors }}</td>
                    </tr>
                  </tbody>
                </table>
                <p v-if="summary.agents.some(row => !row.models)" class="mt-2 text-xs text-muted">Models and errors cover the loaded sessions only.</p>
              </section>

              <section v-if="tokenSegments?.segments.length && summary.totals.totalTokens > 0" aria-label="Tokens by type">
                <ConsoleUsageShareBar
                  label="Tokens by type"
                  :segments="tokenSegments.segments"
                  :format="formatTokens"
                  :note="tokenSegments.complete ? undefined : 'Recorded evidence only. Some sessions did not report every token type. Input can include their cache tokens.'"
                >
                  <template v-if="cacheHitRate !== null" #aside>
                    <span class="text-xs text-muted">Cache hit <span class="text-highlighted tabular-nums">{{ formatConsoleUsageShare(cacheHitRate) }}</span></span>
                  </template>
                </ConsoleUsageShareBar>
                <p v-if="summary.totals.reasoningTokens > 0" class="mt-2 text-xs text-muted">
                  Output includes {{ formatTokenEvidence(summary.totals.reasoningTokens, summary.totals.reasoningTokensAvailable) }} reasoning tokens.
                </p>
              </section>

              <section v-if="costSupported && summary.expensive.length" class="usage-ranked" aria-labelledby="usage-expensive-heading">
                <header>
                  <h2 id="usage-expensive-heading">Most expensive sessions</h2>
                  <span class="text-xs text-dimmed">{{ summary.totals.pricedInvocations }} of {{ summary.totals.invocations }} sessions priced</span>
                </header>
                <ol>
                  <li v-for="(run, index) in summary.expensive" :key="run.id">
                    <span class="usage-ranked__rank">{{ index + 1 }}</span>
                    <span class="usage-ranked__name">
                      <RouterLink v-if="runRoute(run)" :to="runRoute(run)!" :title="run.id">{{ run.usage?.model || run.agent || run.id }}</RouterLink>
                      <span v-else :title="run.id">{{ run.usage?.model || run.agent || run.id }}</span>
                      <small><time :datetime="run.at" :title="formatDateTime(run.at)">{{ formatTimestamp(run.at) }}</time> · {{ run.agent }}</small>
                    </span>
                    <span class="capitalize">{{ run.status }}</span>
                    <span>{{ run.usage?.totalTokens === undefined ? "Unavailable" : formatTokens(run.usage.totalTokens) }}</span>
                    <span class="text-highlighted">{{ run.usage?.cost ? formatCost(run.usage.cost.usd, run.usage.cost.estimated) : "Unavailable" }}</span>
                  </li>
                </ol>
              </section>
            </template>
          </template>
          <template v-else-if="section === 'sessions'">
            <section v-if="summary && !keptSummary" aria-labelledby="session-history-heading">
              <div class="mb-3 flex items-baseline justify-between gap-3">
                <h2 id="session-history-heading" ref="historyHeading" class="scroll-mt-4 text-sm font-semibold outline-none" tabindex="-1">Session history</h2>
                <span class="text-xs text-muted">Newest first</span>
              </div>
              <div v-if="summary.sessions.length" class="overflow-x-auto">
                <table class="w-full min-w-[42rem] table-fixed text-xs" data-slot="session-history">
                  <thead class="text-left text-dimmed">
                    <tr>
                      <th class="h-9 w-[34%] px-3 font-medium" scope="col">Session</th>
                      <th class="h-9 w-[19%] px-3 font-medium" scope="col">Agent / model</th>
                      <th class="h-9 w-[15%] px-3 font-medium" scope="col">Last activity</th>
                      <th class="h-9 w-[13%] px-3 font-medium" scope="col">Status</th>
                      <th class="h-9 px-3 text-right font-medium" scope="col">Tokens</th>
                      <th v-if="costSupported" class="h-9 px-3 text-right font-medium" scope="col">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="session in summary.sessions" :key="session.id" class="border-t border-default hover:bg-elevated/40">
                      <td class="px-3 py-2.5 align-top">
                        <RouterLink v-if="runRoute(session)" :to="runRoute(session)!" class="block truncate font-medium text-highlighted underline-offset-4 hover:underline focus-visible:underline" :title="session.title || session.id">{{ session.title || session.id }}</RouterLink>
                        <span v-else class="block truncate" :title="session.title || session.id">{{ session.title || session.id }}</span>
                      </td>
                      <td class="px-3 py-2.5 align-top"><span class="block truncate" :title="session.agent">{{ session.agent || 'Unknown agent' }}</span><span class="block truncate text-xs text-muted" :title="session.models.join(', ')">{{ session.models.length ? session.models.join(', ') : 'Model unavailable' }}</span></td>
                      <td class="px-3 py-2.5 align-top text-muted"><time :datetime="session.at" :title="formatDateTime(session.at)">{{ formatTimestamp(session.at) }}</time></td>
                      <td class="px-3 py-2.5 align-top"><span class="inline-flex items-center gap-1.5 text-xs" :class="session.status === 'failed' ? 'text-default' : 'text-muted'"><Icon :name="statusIcons[session.status]" class="size-3.5 shrink-0" :class="session.status === 'failed' ? 'text-error' : ''" aria-hidden="true" />{{ statusLabels[session.status] }}</span></td>
                      <td class="px-3 py-2.5 text-right align-top tabular-nums" :class="session.totals.totalTokensAvailable ? 'text-highlighted' : 'text-muted'">{{ formatTokenEvidence(session.totals.totalTokens, session.totals.totalTokensAvailable) }}</td>
                      <td v-if="costSupported" class="px-3 py-2.5 text-right align-top font-medium tabular-nums" :class="session.totals.costAvailable ? 'text-highlighted' : 'text-muted'">{{ formatCostEvidence(session.totals.costUsd, session.totals.costEstimated, session.totals.costAvailable) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-if="!summary.sessions.length && !summary.totals.invocationsAvailable" class="py-6 text-sm text-muted" role="status">Session history is still loading…</p>
              <ConsoleEmpty v-else-if="!summary.sessions.length" v-bind="emptyState" variant="naked" />
              <div v-if="summary.sessions.length || previousCursors.length" class="mt-3 flex items-center justify-between gap-3 text-xs text-muted">
                <span>{{ summary.sessions.length ? `${previousCursors.length * 50 + 1}–${previousCursors.length * 50 + summary.sessions.length} of ${summary.sessionCount}` : `${summary.sessionCount} sessions` }}{{ summary.totals.invocationsAvailable ? '' : ' recorded' }}</span>
                <div class="flex gap-1">
                  <Button aria-label="Previous history page" data-variant="ghost" data-size="xs" :disabled="!previousCursors.length || loading" @click="previousRuns"><span data-slot="label">Previous</span></Button>
                  <Button aria-label="Next history page" data-variant="ghost" data-size="xs" :disabled="!summary.cursor || loading" @click="nextRuns"><span data-slot="label">Next</span></Button>
                </div>
              </div>
            </section>
          </template>
          <template v-else>
            <section aria-labelledby="usage-accounts-heading">
              <h2 id="usage-accounts-heading" class="text-sm font-semibold">Provider accounts</h2>
              <p class="mt-0.5 mb-3 text-xs text-muted">Limits count the whole shared account or credential, not only the sessions in Overview.</p>

              <p v-if="statusError" class="flex items-start gap-2 p-3 text-sm" role="status">
                <Icon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                {{ statusError }}
              </p>
              <div v-else class="grid gap-x-8 lg:grid-cols-2">
                <article
                  v-for="status in accounts"
                  :key="status.account?.id || status.agent"
                  class="space-y-3 border-t border-default py-4"
                >
                  <div class="flex items-center justify-between gap-3">
                    <div>
                      <h3 class="text-sm font-medium">{{ status.provider || "Provider" }} · {{ status.account ? 'Shared credential' : 'Identity unavailable' }}</h3>
                      <p class="text-xs text-muted">{{ status.agents.join(', ') }}</p>
                    </div>
                    <ConsoleBadge
                      :color="
                        status.readiness === 'ready' && !status.stale
                          ? 'success'
                          : status.readiness === 'unavailable'
                            ? 'error'
                            : 'neutral'
                      "
                      variant="subtle"
                      >{{ status.stale ? "Stale" : status.readiness }}</ConsoleBadge
                    >
                  </div>
                  <p v-if="status.reason" class="text-xs text-muted">{{ status.reason }}</p>
                  <p v-if="status.modelCompatibility" class="text-xs text-muted">
                    Model compatibility: {{ status.modelCompatibility.reason || status.modelCompatibility.status }}
                  </p>
                  <p v-if="status.workspaceCapacity" class="text-xs text-muted">
                    Workspace capacity: {{ status.workspaceCapacity.reason || status.workspaceCapacity.status }}
                  </p>
                  <div class="flex flex-wrap gap-3 text-xs text-muted">
                    <span v-if="status.authenticated !== undefined"
                      >Account: {{ status.authenticated ? "Signed in" : "Signed out" }}</span
                    >
                    <span>Checked <time :datetime="status.checkedAt" :title="formatDateTime(status.checkedAt)">{{ formatTimestamp(status.checkedAt) }}</time></span>
                  </div>
                  <div
                    v-for="limit in status.usageLimits?.windows ?? []"
                    :key="limit.id"
                    class="space-y-1.5"
                  >
                    <div class="flex justify-between gap-3 text-xs">
                      <span>{{ limit.label }}</span
                      ><span class="tabular-nums">{{ limit.usedPercent.toFixed(0) }}% used</span>
                    </div>
                    <progress
                      class="h-1.5 w-full accent-primary"
                      :value="Math.min(100, Math.max(0, limit.usedPercent))"
                      max="100"
                      :aria-label="limit.label"
                    />
                    <p v-if="limit.resetsAt" class="text-xs text-muted">
                      Resets <time :datetime="limit.resetsAt" :title="formatDateTime(limit.resetsAt)">{{ formatTimestamp(limit.resetsAt) }}</time>
                    </p>
                  </div>
                  <p v-if="status.usageLimits?.unavailable" class="text-xs text-muted">
                    Subscription usage
                    {{
                      status.usageLimits.unavailable.reason === "unsupported"
                        ? "is not reported by this provider"
                        : "could not be checked"
                    }}.
                  </p>
                </article>
              </div>
            </section>
          </template>
        <ConsoleDialog
          v-model:open="modelDetailOpen"
          sheet
          :title="selectedModel?.model || 'Model'"
          description="Model usage in this period"
          :ui="{ description: 'sr-only' }"
        >
          <template #body>
            <ConsoleUsageModelDetail
              v-if="summary && selectedModel"
              :model="selectedModel"
              :totals="summary.totals"
              :buckets="summary.buckets"
              :metric="metric"
              :cost-supported="costSupported"
              :resolution="summary.resolution"
              :from="summary.from"
              :to="summary.to"
            />
          </template>
        </ConsoleDialog>
        </main>

        <Teleport defer to="#usage-filters-narrow" :disabled="!narrow">
          <aside id="usage-filters" class="usage-filters" aria-label="Usage filters" :data-open="filtersOpen || undefined">
            <ConsoleInput v-model="searchInput" type="search" icon="i-lucide-search" placeholder="Search sessions" aria-label="Search sessions" size="sm" variant="ghost" class="w-full" input-class="text-base sm:text-sm md:text-sm/4" />
            <section aria-labelledby="usage-filter-agents">
              <h2 id="usage-filter-agents"><span>Agents</span><small v-if="!keptSummary && agentRows.length">{{ agentRows.length }}</small></h2>
              <ul>
                <li>
                  <button type="button" :aria-pressed="selectedAgent === 'all'" @click="selectedAgent = 'all'">
                    <span class="usage-filters__check" aria-hidden="true" /><span class="usage-filters__name">All agents</span>
                    <span class="usage-filters__count">{{ keptSummary ? "" : summary?.sessionCount ?? "" }}</span>
                  </button>
                </li>
                <li v-for="row in agentRows" :key="row.agent">
                  <button type="button" :aria-pressed="selectedAgent === `agent:${row.agent}`" @click="selectedAgent = `agent:${row.agent}`">
                    <span class="usage-filters__check" aria-hidden="true" /><span class="usage-filters__name" :title="row.agent">{{ row.agent || 'Unknown agent' }}</span>
                    <span class="usage-filters__count">{{ keptSummary ? "" : row.count }}</span>
                  </button>
                </li>
              </ul>
            </section>
            <section aria-labelledby="usage-filter-status">
              <h2 id="usage-filter-status"><span>Status</span></h2>
              <ul>
                <li v-for="option in statusOptions" :key="option.value">
                  <button type="button" :aria-pressed="status === option.value" @click="status = option.value">
                    <span class="usage-filters__check" aria-hidden="true" /><span class="usage-filters__name">{{ option.label }}</span>
                  </button>
                </li>
              </ul>
            </section>
            <button v-if="filtered" type="button" class="usage-filters__clear" @click="clearFilters">Clear filters</button>
            <p class="usage-filters__note">Filters apply to every view.<template v-if="costSupported"> Spend adds the cost each session reported or estimated.</template> <code>vitehub agent usage</code> reads the same data.</p>
          </aside>
        </Teleport>
      </div>
    </template>
  </ConsoleDashboardPanel>
</template>

<style>
/* Usage reads like a dashboard of numbers: text toggles, big tabular figures, hairline rows, and no boxed cards. */
.usage-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 16rem;
  height: 100%;
  min-height: 0;
}

.usage-page__main {
  display: flex;
  flex-direction: column;
  gap: 1.75rem;
  min-height: 0;
  overflow-y: auto;
  container: usage-main / inline-size;
}

.usage-page__controls {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
}

.usage-toggles {
  display: flex;
  gap: 1rem;
}

.usage-toggles button {
  border-block-end: 1px solid transparent;
  position: relative;
  color: var(--muted-foreground);
  font-size: 0.8125rem;
  padding-block: 0.25rem;
  transition: color 150ms ease, border-color 150ms ease;
}

/* The text toggles are short. The hit area grows to 40 px tall and stays inside the 1 rem gap to the next one. */
.usage-toggles button::before {
  content: "";
  inset: -0.5rem -0.375rem;
  position: absolute;
}

.usage-toggles button:hover {
  color: var(--foreground);
}

.usage-toggles button:is([aria-pressed="true"], [aria-current="page"]) {
  border-block-end-color: var(--foreground);
  color: var(--foreground);
}

.usage-toggles--small button {
  font-size: 0.75rem;
}

.usage-toggles__divider {
  background: var(--border);
  height: 1rem;
  width: 1px;
}

.usage-page__caption {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  margin-block-start: -1rem;
}

.usage-share__bar {
  display: flex;
  gap: 2px;
  height: 0.375rem;
}

.usage-share__bar > span {
  background-color: var(--share-color);
  flex: var(--share-value) 1 0;
  min-width: 0.25rem;
  user-select: none;
}

.usage-share__bar > span:first-child {
  border-end-start-radius: 9999px;
  border-start-start-radius: 9999px;
}

.usage-share__bar > span:last-child {
  border-end-end-radius: 9999px;
  border-start-end-radius: 9999px;
}

.usage-ranked > header {
  align-items: baseline;
  display: flex;
  justify-content: space-between;
  margin-block-end: 0.5rem;
}

.usage-ranked h2 {
  color: var(--foreground);
  font-size: 0.8125rem;
  font-weight: 500;
}

.usage-ranked ol {
  list-style: none;
  margin: 0;
  overflow-x: auto;
  padding: 0;
}

.usage-ranked li {
  align-items: center;
  border-block-start: 1px solid var(--border);
  color: var(--muted-foreground);
  column-gap: 1rem;
  display: grid;
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  grid-template-columns: 1.5rem minmax(0, 1fr) 5rem 7rem 4.5rem;
  min-height: 2.75rem;
  padding-block: 0.5rem;
}

.usage-ranked li > span:nth-child(n + 3) {
  text-align: end;
}

@container usage-main (width < 34rem) {
  .usage-ranked ol {
    column-gap: 0.5rem;
    display: grid;
    grid-template-columns: max-content minmax(6rem, 1fr) repeat(3, max-content);
  }

  .usage-ranked li {
    column-gap: inherit;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
  }
}

.usage-ranked li.usage-ranked__head {
  border-block-start: 0;
  color: var(--ui-text-dimmed);
  font-size: 0.6875rem;
  min-height: 1.5rem;
  padding-block: 0;
}

.usage-ranked__rank {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
}

.usage-ranked__name {
  display: grid;
  gap: 0.375rem;
  justify-items: start;
  min-width: 0;
}

.usage-ranked__name > :is(button, a, span:not(.usage-ranked__bar)) {
  color: var(--foreground);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.usage-ranked__name > :is(button, a):hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}

.usage-ranked__name small {
  color: var(--ui-text-dimmed);
  font-size: 0.6875rem;
}

.usage-ranked__bar {
  background: var(--foreground);
  pointer-events: none;
  border-radius: 9999px;
  height: 2px;
  max-width: 12rem;
}

.usage-filters {
  border-inline-start: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
  min-height: 0;
  overflow-y: auto;
  padding: var(--vh-console-page-top) 1rem 2rem;
}

.usage-filters h2 {
  align-items: baseline;
  color: var(--foreground);
  display: flex;
  font-size: 0.8125rem;
  font-weight: 500;
  gap: 0.375rem;
  margin-block-end: 0.375rem;
}

.usage-filters h2 small {
  color: var(--ui-text-dimmed);
  font-size: 0.6875rem;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.usage-filters ul {
  list-style: none;
  margin: 0;
  padding: 0;
}

.usage-filters li button {
  align-items: center;
  color: var(--muted-foreground);
  display: flex;
  font-size: 0.8125rem;
  gap: 0.5rem;
  min-height: 2rem;
  text-align: start;
  transition: color 150ms ease;
  width: 100%;
}

.usage-filters li button:hover,
.usage-filters li button[aria-pressed="true"] {
  color: var(--foreground);
}

.usage-filters__check {
  border: 1px solid var(--ui-border-accented);
  border-radius: 0.1875rem;
  flex: none;
  height: 0.75rem;
  width: 0.75rem;
}

[aria-pressed="true"] > .usage-filters__check {
  background: var(--foreground);
  border-color: var(--foreground);
}

.usage-filters__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.usage-filters__count {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}

.usage-filters__clear {
  align-self: start;
  color: var(--muted-foreground);
  font-size: 0.75rem;
  text-decoration: underline;
  text-underline-offset: 4px;
}

.usage-filters__note {
  color: var(--ui-text-dimmed);
  font-size: 0.6875rem;
  line-height: 1.5;
}

@media (max-width: 64rem) {
  .usage-page {
    display: block;
    overflow-y: auto;
  }

  .usage-page__main,
  .usage-filters {
    overflow: visible;
  }

  .usage-filters {
    border-block-end: 1px solid var(--border);
    border-inline-start: 0;
    padding: 0 0 1.25rem;
  }

  .usage-filters:not([data-open]) {
    display: none;
  }

  .usage-page__filters-toggle {
    margin-inline-start: auto;
  }
}

@media (width > 64rem) {
  .usage-page__filters-toggle {
    display: none;
  }
}

@media (max-width: 40rem) {
  .usage-page__main {
    gap: 1.25rem;
    padding-bottom: 3rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .usage-toggles button,
  .usage-filters li button {
    transition: none;
  }
}
</style>
