<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { CopyButton, Status } from "@vite-hub/ui";
import type { ServerEnvDescriptionEntry } from "@vite-hub/env";
import * as v from "valibot";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";

import { consoleEnvName, groupConsoleEnv } from "../client/env-groups";
import { envStatusFix, indexEnvStatuses, parseEnvInspect } from "../client/env-status";
import type { ConsoleEnvInspect, ConsoleEnvStatus } from "../client/env-status";
import { ConsoleRequestError, requestConsole, requestConsoleOperation } from "../client/request";
import { querySelection, queryText, useConsoleQuery } from "../client/route-query";
import { consoleEmptyDocs, consoleEmptyPrompt, consoleEnvPushPrompt } from "../client/prompts/empty";
import { rememberConsoleSection } from "../sections";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePageToolbar from "./console-page-toolbar.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleEnvDetails from "./console-env-details.vue";
import ConsoleState from "./console-state.vue";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleAlert from "./console-alert.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

const descriptionSchema = v.object({
  entries: v.array(
    v.object({
      path: v.optional(v.string()),
      description: v.optional(v.string()),
      names: v.optional(v.array(v.string())),
      source: v.picklist(["env", "literal", "provider"]),
      provider: v.optional(v.string()),
      secret: v.boolean(),
      required: v.boolean(),
      hasDefault: v.boolean(),
      type: v.optional(v.string()),
    }),
  ),
});
const props = defineProps<{
  agentsBase: string;
  definitionsBase: string;
  kvBase: string;
  envBase: string;
  searchBase: string;
  sectionsBase: string;
}>();
const entries = ref<readonly ServerEnvDescriptionEntry[]>([]);
const { q: search, source, variable } = useConsoleQuery({
  q: queryText(),
  source: queryText({ fallback: "all" }),
  variable: querySelection(),
});
const attentionOnly = ref(false);
function clearFilters(): void {
  search.value = "";
  source.value = "all";
  attentionOnly.value = false;
}
const undisclosed = shallowRef<ServerEnvDescriptionEntry>();
const selected = computed({
  get: () => undisclosed.value ?? (variable.value ? entries.value.find((entry) => entry.path === variable.value) : undefined),
  set: (entry: ServerEnvDescriptionEntry | undefined) => {
    undisclosed.value = entry && !entry.path ? entry : undefined;
    if (variable.value === entry?.path) return;
    variable.value = entry?.path;
  },
});
const loading = ref(true);
const failed = ref<unknown>();
const inspection = shallowRef<ConsoleEnvInspect>();
const statuses = computed<ReadonlyMap<ServerEnvDescriptionEntry, ConsoleEnvStatus> | undefined>(() =>
  inspection.value ? indexEnvStatuses(entries.value, inspection.value.entries) : undefined,
);
const fix = computed(() => (inspection.value ? envStatusFix(inspection.value) : undefined));
const statusFailed = ref(false);
const checking = ref(false);
const checkedAt = ref<Date>();
const statusUnavailable = ref(false);
let request: AbortController | undefined;
const detailOpen = computed({
  get: () => Boolean(selected.value),
  set: (open: boolean) => {
    if (!open) selected.value = undefined;
  },
});
const sourceLabel = (entry: ServerEnvDescriptionEntry) =>
  entry.source === "env"
    ? "Host environment"
    : entry.source === "literal"
      ? "Application config"
      : entry.provider || "External provider";
const sourceItems = computed(() => [
  { label: "All sources", value: "all" },
  ...Array.from(new Set(entries.value.map(sourceLabel)))
    .sort()
    .map((label) => ({ label, value: label })),
]);
const rows = computed(() => {
  const query = search.value.trim().toLowerCase();
  return entries.value.filter(
    (entry) =>
      (source.value === "all" || sourceLabel(entry) === source.value) &&
      (!attentionOnly.value || Boolean(statuses.value?.get(entry)?.blocking)) &&
      `${consoleEnvName(entry) ?? ""} ${sourceLabel(entry)} ${entry.type ?? ""}`.toLowerCase().includes(query),
  );
});
const groups = computed(() => groupConsoleEnv(rows.value));
const secretCount = computed(() => entries.value.filter((entry) => entry.secret).length);
const summary = computed(() => {
  const total = plural(entries.value.length, "variable");
  if (rows.value.length !== entries.value.length) return `${rows.value.length} of ${total}`;
  return secretCount.value ? `${total} · ${plural(secretCount.value, "secret")}` : total;
});
const blockingCount = computed(() => entries.value.filter((entry) => statuses.value?.get(entry)?.blocking).length);
const statusLabels: Record<ConsoleEnvStatus["status"], string> = {
  available: "Available",
  defaulted: "Default",
  error: "Provider error",
  invalid: "Invalid",
  missing: "Missing",
};
function plural(count: number, word: string) {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}
function status(entry: ServerEnvDescriptionEntry) {
  const value = statuses.value?.get(entry);
  if (!value) return undefined;
  return {
    label: statusLabels[value.status],
    tone: value.blocking ? "error" : value.status === "available" ? "success" : "neutral",
  } as const;
}
async function refresh() {
  request?.abort();
  const current = new AbortController();
  request = current;
  loading.value = true;
  checking.value = true;
  failed.value = undefined;
  statusFailed.value = false;
  statusUnavailable.value = false;
  const status: Promise<{ value: ConsoleEnvInspect } | { error: unknown }> = requestConsoleOperation("env.inspect", {}, { signal: current.signal })
    .then((value) => ({ value: parseEnvInspect(value) }))
    .catch((error: unknown) => ({ error }));
  try {
    const result = v.parse(descriptionSchema, await requestConsole(props.envBase, { signal: current.signal }));
    if (current.signal.aborted) return;
    entries.value = result.entries;
    const answer = await status;
    if (current.signal.aborted) return;
    checkedAt.value = new Date();
    if ("value" in answer) inspection.value = answer.value;
    else {
      inspection.value = undefined;
      if (answer.error instanceof ConsoleRequestError && answer.error.status === 404) statusUnavailable.value = true;
      else statusFailed.value = true;
    }
    if (!blockingCount.value) attentionOnly.value = false;
    if (!sourceItems.value.some((item) => item.value === source.value)) source.value = "all";
    if (undisclosed.value && !entries.value.includes(undisclosed.value)) undisclosed.value = undefined;
  } catch (cause) {
    if (current.signal.aborted) return;
    failed.value = cause;
  } finally {
    if (!current.signal.aborted) {
      loading.value = false;
      checking.value = false;
    }
  }
}
const checkedTime = computed(() => checkedAt.value?.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" }));
onMounted(() => {
  rememberConsoleSection("env");
  void refresh();
});
onBeforeUnmount(() => request?.abort());
</script>

<template>
    <ConsoleSearch
      :agents-base="agentsBase"
      :definitions-base="definitionsBase"
      :kv-base="kvBase"
      :search-base="searchBase"
      :sections-base="sectionsBase"
    />
    <ConsoleDashboardPanel id="env">
      <ConsolePageHeader title="Env" :toggle="false">
        <template #right>
          <Button
            data-variant="ghost"
            data-size="sm"
            data-compact
            :disabled="loading || checking"
            :aria-busy="checking || undefined"
            @click="refresh()"
          >
            <Icon v-if="checking" name="i-lucide-loader-circle" data-slot="spinner" />
            <Icon v-else name="i-lucide-heart-pulse" data-slot="leadingIcon" />
            <span data-slot="label">Check status</span>
          </Button>
        </template>
      </ConsolePageHeader>
      <ConsolePageToolbar v-if="entries.length || loading" width="page">
        <ConsoleInput
          v-model="search"
          class="w-full sm:w-64"
          icon="i-lucide-search"
          placeholder="Filter variables…"
          :disabled="!entries.length"
          aria-label="Filter variables"
        />
        <ConsoleSelect
          v-if="sourceItems.length > 2"
          v-model="source"
          :items="sourceItems"
          class="w-44"
          aria-label="Filter by source"
        />
        <div class="ms-auto flex items-center gap-3 text-xs text-muted tabular-nums" aria-live="polite">
          <span v-if="statusFailed" role="alert" class="text-error">Could not check status. Try again.</span>
          <span v-else-if="statusUnavailable">This app cannot check status. Update vite-hub.</span>
          <Button
            v-else-if="statuses && blockingCount"
            :class="attentionOnly ? 'bg-elevated' : undefined"
            :aria-pressed="attentionOnly"
            data-variant="outline"
            data-size="sm"
            @click="attentionOnly = !attentionOnly"
          >
            <Status :label="`${blockingCount} blocked`" tone="error" />
          </Button>
          <Status v-else-if="statuses" label="All values resolve" tone="success" />
          <span v-if="checkedTime && !checking && !statusFailed" class="text-dimmed max-sm:hidden">Checked at {{ checkedTime }}</span>
          <span v-if="entries.length" class="max-sm:hidden">{{ summary }}</span>
        </div>
      </ConsolePageToolbar>

      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <ConsoleState v-if="failed" :error="failed" title="Could not load Env declarations" :retry="() => refresh()" />
        <div v-else-if="loading && !entries.length" class="vitehub-console-page grid gap-2" aria-busy="true">
          <div data-slot="skeleton" aria-hidden="true" class="mb-1 h-4 w-32" />
          <div v-for="index in 8" :key="index" data-slot="skeleton" aria-hidden="true" class="h-10 w-full" />
        </div>
        <ConsoleState
          v-else-if="!entries.length"
          icon="i-vitehub-env"
          title="No Server Env declared"
          :prompt="consoleEmptyPrompt('env')"
          fix="Declare a value under `env.server` in the ViteHub config, such as `vite.config.ts` or `nuxt.config.ts`."
          :docs="consoleEmptyDocs('env')"
        />
        <ConsoleEmpty
          v-else-if="!rows.length"
          variant="naked"
          class="my-auto"
          icon="i-lucide-search"
          data-export-omit
          :title="search.trim() ? `No variables match “${search.trim()}”` : 'No variables match these filters'"
          :actions="[{ label: 'Clear filters', variant: 'ghost', onClick: clearFilters }]"
         />
        <main v-else class="vitehub-console-page grid gap-6">
          <ConsoleAlert v-if="fix" role="alert" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="fix.title" description-class="mt-2 grid gap-2 text-default">
            <template #description>
              <template v-for="step in fix.steps" :key="step.text">
                <ConsoleCopyPrompt v-if="step.command" :prompt="consoleEnvPushPrompt(step.command)">
                  <p class="text-pretty"><ConsoleCodeText :text="step.text" /></p>
                  <div class="flex min-w-0 items-center gap-2 rounded-md border border-default bg-default py-1 ps-3 pe-1">
                    <code class="min-w-0 flex-1 font-mono text-xs text-highlighted max-sm:wrap-anywhere sm:overflow-x-auto sm:whitespace-nowrap sm:pe-4 sm:mask-r-from-[calc(100%-1rem)]">{{ step.command }}</code>
                    <CopyButton :value="step.command" size="xs" color="neutral" aria-label="Copy command" />
                  </div>
                </ConsoleCopyPrompt>
                <p v-else class="text-pretty"><ConsoleCodeText :text="step.text" /></p>
              </template>
            </template>
          </ConsoleAlert>
          <section
            v-for="group in groups"
            :key="group.name ?? '(undisclosed)'"
            class="grid gap-2"
            :aria-label="group.name || (group.name === '' ? 'Other variables' : 'Undisclosed variables')"
          >
            <h2 v-if="groups.length > 1" class="flex items-baseline gap-2 px-1 text-xs">
              <span v-if="group.name" class="font-mono font-medium text-highlighted">{{ group.name }}</span>
              <span v-else class="font-medium text-highlighted">{{ group.name === "" ? "Other" : "Undisclosed" }}</span>
              <span class="text-dimmed tabular-nums">{{ group.rows.length }}</span>
              <span v-if="group.name === undefined" class="text-dimmed">Their declarations do not disclose a name.</span>
            </h2>
            <!-- The list does not clip, so the focus ring of a row stays visible. The end rows round their own corners. -->
            <ul role="list" class="divide-y divide-default rounded-lg border border-default">
              <li v-for="(row, index) in group.rows" :key="row.entry.path ?? `undisclosed-${index}`" class="first:*:rounded-t-md last:*:rounded-b-md">
                <button
                  type="button"
                  class="group grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-3 py-2 text-start hover:bg-elevated"
                  data-focus-inset
                  :aria-current="selected === row.entry ? 'true' : undefined"
                  @click="selected = row.entry"
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <span v-if="row.name" class="truncate font-mono text-[13px]" :title="consoleEnvName(row.entry)"
                      ><span class="text-dimmed">{{ row.parent }}</span><span class="text-highlighted">{{ row.name }}</span></span
                    >
                    <span v-else class="truncate text-[13px] text-muted">Undisclosed name</span>
                    <span v-if="!row.entry.required" class="hidden shrink-0 text-xs text-muted sm:inline">Optional</span>
                    <span v-if="row.entry.secret" class="inline-flex shrink-0 items-center gap-1 text-xs text-muted">
                      <Icon name="i-lucide-lock" class="size-3" aria-hidden="true" /><span class="max-sm:sr-only">Secret</span>
                    </span>
                  </span>
                  <span class="flex items-center gap-4 text-xs">
                    <Status v-if="status(row.entry)" class="w-28 max-sm:hidden" v-bind="status(row.entry)" />
                    <span class="hidden w-36 truncate text-muted sm:block">{{ sourceLabel(row.entry) }}</span>
                    <Icon name="i-lucide-chevron-right" class="size-3.5 text-dimmed group-hover:text-muted" aria-hidden="true" />
                  </span>
                  <Status v-if="status(row.entry)" class="col-span-2 text-xs sm:hidden" v-bind="status(row.entry)" />
                  <!-- The host variable names in read order. The name that supplied the value is highlighted. -->
                  <span v-if="row.entry.names?.length" class="col-span-2 flex min-w-0 flex-wrap gap-x-3 font-mono text-xs text-dimmed">
                    <span
                      v-for="name in row.entry.names"
                      :key="name"
                      :class="statuses?.get(row.entry)?.name === name ? 'text-highlighted' : undefined"
                      :title="statuses?.get(row.entry)?.name === name ? `${name} supplied the value` : undefined"
                    >{{ name }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </section>
        </main>
      </div>
    </ConsoleDashboardPanel>
    <ConsoleDialog
      v-model:open="detailOpen"
      sheet
      :title="(selected && consoleEnvName(selected)) || 'Undisclosed name'"
      description="Declaration details"
      :ui="{ title: 'font-mono text-sm', description: 'sr-only' }"
    >
      <template #body
        ><ConsoleEnvDetails v-if="selected" :entry="selected" :status="selected && status(selected)" :supplied-by="selected && statuses?.get(selected)?.name"
      /></template>
    </ConsoleDialog>
</template>
