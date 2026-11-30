<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Status } from "@vite-hub/ui";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { ConsoleContributedSection, ConsoleDefinitionSummary, ConsoleRecord, ConsoleSectionContent } from "../definitions";
import { requestConsole } from "../client/request";
import { consoleQueryText, queryText, useConsoleQuery } from "../client/route-query";
import { loadConsoleNavigation } from "../client/sections";
import { consoleScheduleRunDescription, runConsoleScheduleDefinition } from "../client/schedule-run";
import type { ConsoleScheduleRunView } from "../client/schedule-run";
import { parseConsoleSectionContent } from "../definitions";
import { isConsoleSectionReadOnly } from "../client/read-only";
import { consoleDefinitionsDocs, consoleDefinitionsPrompt } from "../client/prompts/empty";
import { rememberConsoleSection } from "../sections";
import { consoleInitials, consoleStatusValue } from "../client/format";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePageToolbar from "./console-page-toolbar.vue";
import ConsolePropertyList from "./console-property-list.vue";
import ConsoleRateLimit from "./console-rate-limit.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleSetupHint from "./console-setup-hint.vue";
import ConsoleState from "./console-state.vue";
import ConsoleWorkflowActions from "./console-workflow-actions.vue";
import ConsoleValue from "./console-value.vue";
import ConsoleWorkspaceBrowser from "./console-workspace-browser.vue";
import { viteHubErrorDiagnostics } from "../../../error-diagnostics";
import ConsoleEmpty from "./console-empty.vue";
import ConsoleSection from "./console-section.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleAvatar from "./console-avatar.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import ConsoleDashboardSidebar from "./console-dashboard-sidebar.vue";

const props = defineProps<{
  agentsBase: string;
  definitionsBase: string;
  /** Descriptor of the contributed section. The owner package defines it. */
  details: ConsoleContributedSection;
  kvBase: string;
  /** Route of the Rate Limits operations. Only the Rate Limits section reads and resets counters. */
  rateLimitBase?: string;
  scheduleRunBase?: string;
  searchBase: string;
  sectionsBase: string;
  /** Console route of the `workflow.*` operations. Set on the Workflows section. */
  workflowBase?: string;
  /** Console route of `workspaces.files`. Set on a section with the `workspace-browser` view. */
  workspaceFilesBase?: string;
}>();

interface ConsoleSectionEntry {
  detail: string;
  id: string;
}

const route = useRoute();
const router = useRouter();
const sidebarOpen = ref(false);
const content = ref<ConsoleSectionContent>();
const selectedName = ref<string>();
const loading = ref(true);
const hasMounted = ref(false);
const error = ref<unknown>();
const scheduleRuns = ref(new Map<string, ConsoleScheduleRunView>());
const runningSchedule = ref<string>();
let request: AbortController | undefined;

const section = computed(() => props.details.id);
// The name search lives in the URL with the selection, so a reload or a shared link opens the same list.
const { q: search } = useConsoleQuery({ q: queryText() }, {
  active: current => current.meta.consoleSection === props.details.id,
});
function clearSearch(): void {
  search.value = "";
}
const sectionReadOnly = ref(false);
const sectionDetails = computed(() => props.details);
const emptyPrompt = computed(() => consoleDefinitionsPrompt(props.details.id));
const emptyDocs = computed(() => consoleDefinitionsDocs(props.details.id));
// A Workspace browser lists its Definitions like a catalog. The main view browses the selected Workspace.
const workspaceBrowser = computed(() => props.details.view.kind === "workspace-browser" && Boolean(props.workspaceFilesBase));
const catalogView = computed(() => props.details.view.kind === "definition-catalog" || props.details.view.kind === "workspace-browser");
const recordColumns = computed(() => props.details.view.kind === "record-table" ? props.details.view.columns : []);
const selectionQuery = computed(() => catalogView.value ? "definition" : "record");
const itemsTitle = computed(() => catalogView.value ? `${sectionDetails.value.label} Definitions` : sectionDetails.value.label);
const definitions = computed<readonly ConsoleDefinitionSummary[]>(() =>
  content.value?.kind === "definition-catalog" ? content.value.definitions : [],
);
const records = computed<readonly ConsoleRecord[]>(() =>
  content.value?.kind === "record-table" ? content.value.records : [],
);
const entries = computed<ConsoleSectionEntry[]>(() =>
  catalogView.value
    ? definitions.value.map((definition) => ({ detail: sourceLabel(definition.source), id: definition.name }))
    : records.value.map((row) => ({ detail: recordSummary(row), id: row.id })),
);
const selectedDefinition = computed(() =>
  definitions.value.find((definition) => definition.name === selectedName.value),
);
const selectedRecord = computed(() => records.value.find((row) => row.id === selectedName.value));
// Records with a link get a last column that opens it, such as a comment thread on its page.
const recordLinks = computed(() => records.value.some((row) => row.link));
// The Console lists the operations that run app code and that this request may run. `console.invoke` off or a read-only
// grant leaves them out, so the page offers no action that the server would refuse.
const registeredOperations = ref<readonly string[]>([]);
const canRunSelected = computed(() =>
  Boolean(props.scheduleRunBase && registeredOperations.value.includes("schedule.run") && (selectedDefinition.value?.runnable || selectedRecord.value?.runnable)),
);
const selectedRun = computed(() =>
  selectedName.value ? scheduleRuns.value.get(selectedName.value) : undefined,
);
const selectedEntry = computed(() => entries.value.find((entry) => entry.id === selectedName.value));
const filterPrefix = "filter.";
/** Columns that the owner marked as filters, such as the status of a comment, with the values that the records have. */
const filterColumns = computed(() => recordColumns.value
  .filter(column => column.filter)
  .map(column => ({ ...column, values: [...new Set(records.value.map(row => row.cells[column.key]).filter(Boolean))].sort() })));
// A column filter is a link like the search: `?filter.status=open`. Filters for other columns are ignored.
const columnFilters = computed(() => Object.fromEntries(filterColumns.value.flatMap((column) => {
  const value = consoleQueryText(route.query[`${filterPrefix}${column.key}`]);
  return value ? [[column.key, value]] : [];
})));
function setColumnFilter(key: string, value: unknown): void {
  const next = consoleQueryText(value);
  void router.replace({ query: { ...route.query, [`${filterPrefix}${key}`]: next && next !== anyValue ? next : undefined } });
}
const anyValue = "*";
function filterItems(column: { label: string, values: string[] }) {
  return [{ label: `Any ${column.label.toLowerCase()}`, value: anyValue }, ...column.values.map(value => ({ label: value, value }))];
}
function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query);
}
/** Entries whose name or detail contains the search. */
const visibleEntries = computed(() => {
  const query = search.value.trim().toLowerCase();
  return query ? entries.value.filter(entry => matches(`${entry.id} ${entry.detail}`, query)) : entries.value;
});
/** Records with the column filter values whose id or cells contain the search, such as a recipient or a page. */
const visibleRecords = computed(() => {
  const query = search.value.trim().toLowerCase();
  return records.value.filter(row =>
    Object.entries(columnFilters.value).every(([key, value]) => row.cells[key] === value)
    && (!query || matches([row.id, ...Object.values(row.cells)].join(" "), query)));
});
const recordsFiltered = computed(() => Boolean(search.value.trim()) || Object.keys(columnFilters.value).length > 0);
function clearRecordFilters(): void {
  search.value = "";
  const query = Object.fromEntries(Object.entries(route.query).filter(([key]) => key !== "q" && !key.startsWith(filterPrefix)));
  void router.replace({ query });
}
// A detail line that every entry shares, such as "Queue" under each Queue, tells nothing, so the sidebar hides it.
const showEntryDetail = computed(() => new Set(entries.value.map((entry) => entry.detail)).size > 1);
/** Records open in a slideover over the full table. Closing it clears the selection. */
const recordOpen = computed({
  get: () => Boolean(selectedRecord.value),
  set: (open: boolean) => {
    if (!open) selectRecord(undefined);
  },
});

/** A manual run result as a status: `Run succeeded` with a green dot, or why it did not run. */
function runStatus(run: ConsoleScheduleRunView): { label: string, pending?: boolean, tone: "error" | "neutral" | "success" | "warning" } {
  const status = consoleStatusValue(run.status);
  return {
    label: run.status === "unavailable" ? "Could not run this Schedule" : `Run ${run.status}`,
    tone: status?.tone ?? "neutral",
    ...(status?.pending ? { pending: true } : {}),
  };
}

async function runSelectedSchedule(): Promise<void> {
  const name = selectedRecord.value?.cells.schedule || selectedName.value;
  if (!name || !props.scheduleRunBase || !canRunSelected.value || runningSchedule.value) return;
  const selection = selectedName.value;
  if (!selection) return;
  runningSchedule.value = selection;
  try {
    const run = await runConsoleScheduleDefinition(props.scheduleRunBase, name);
    scheduleRuns.value.set(selection, run);
  } finally {
    runningSchedule.value = undefined;
  }
}

function sourceLabel(value: string): string {
  return value
    .split("-")
    .filter(Boolean)
    .map((part) => `${part[0]?.toLocaleUpperCase() || ""}${part.slice(1)}`)
    .join(" ");
}

/** The first column names a record, such as an Email subject. The id is the fallback. */
function recordTitle(row: ConsoleRecord): string {
  return recordSummary(row) || row.id;
}

function recordSummary(row: ConsoleRecord): string {
  const column = recordColumns.value[0];
  return column ? row.cells[column.key] || "" : "";
}

function queryValue(): string | undefined {
  const value = route.query[selectionQuery.value];
  return typeof value === "string" ? value : undefined;
}

async function loadDefinitions(): Promise<void> {
  request?.abort();
  const previousSelection = selectedName.value ?? (catalogView.value ? undefined : queryValue());
  content.value = undefined;
  selectedName.value = undefined;
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  const current = section.value;
  // A Workspace browser lists catalog content. Its main view reads the files itself.
  const kind = props.details.view.kind === "workspace-browser" ? "definition-catalog" : props.details.view.kind;
  try {
    const installed = parseConsoleSectionContent(
      await requestConsole(props.definitionsBase, {
        query: { section: current },
        signal: controller.signal,
      }),
      current,
    );
    if (!installed || installed.kind !== kind) {
      throw viteHubErrorDiagnostics.VITE_HUB_R0098({ message: "The Console returned an invalid definition catalog." });
    }
    if (request !== controller) return;
    content.value = installed;
    selectedName.value = entries.value.some((entry) => entry.id === previousSelection)
      ? previousSelection
      : catalogView.value ? entries.value[0]?.id : undefined;
    if (!catalogView.value && selectedName.value === undefined) selectRecord(undefined, "replace");
    error.value = undefined;
  } catch (requestError) {
    if (
      requestError instanceof Object &&
      "name" in requestError &&
      requestError.name === "AbortError"
    )
      return;
    if (request === controller) error.value = requestError;
  } finally {
    if (request === controller) {
      request = undefined;
      loading.value = false;
    }
  }
}

/** A selection adds a history entry, so Back returns to the previous one. A selection that the page corrects replaces it. */
function selectRecord(name: string | undefined, history: "push" | "replace" = "push"): void {
  if (name) return selectDefinition(name);
  selectedName.value = undefined;
  const { [selectionQuery.value]: selection, ...query } = route.query;
  if (selection !== undefined) void (history === "push" ? router.push({ query }) : router.replace({ query }));
}

function selectDefinition(name: string): void {
  sidebarOpen.value = false;
  if (route.query[selectionQuery.value] !== name) {
    const query = { ...route.query, [selectionQuery.value]: name };
    // A new Rate Limit starts without a counter; history entries keep their own keys.
    if (section.value === "rate-limits") delete query.key;
    if (section.value === "workspaces") {
      delete query.ref;
      delete query.revision;
      delete query.file;
    }
    void router.push({ query });
  } else {
    // Commit the selection with its URL so the counter reads the destination's key.
    selectedName.value = name;
  }
}

onMounted(() => {
  hasMounted.value = true;
  void isConsoleSectionReadOnly(props.sectionsBase, section.value).then((value) => { sectionReadOnly.value = value; });
  rememberConsoleSection(section.value);
  selectedName.value = queryValue() ?? selectedName.value;
  void loadDefinitions();
  void loadConsoleNavigation(props.sectionsBase).then((navigation) => {
    registeredOperations.value = navigation?.operations ?? [];
  });
});

watch(section, (current) => {
  void isConsoleSectionReadOnly(props.sectionsBase, current).then((value) => { sectionReadOnly.value = value; });
  rememberConsoleSection(current);
  scheduleRuns.value.clear();
  content.value = undefined;
  error.value = undefined;
  selectedName.value = queryValue();
  void loadDefinitions();
});

watch(
  () => route.query[selectionQuery.value],
  (name) => {
    if (name === undefined) {
      selectedName.value = catalogView.value ? entries.value[0]?.id : undefined;
    } else if (
      typeof name === "string" &&
      entries.value.some((entry) => entry.id === name)
    ) {
      selectDefinition(name);
    }
  },
);
onBeforeUnmount(() => request?.abort());
</script>

<template>
    <!-- Records list in the page table, so only Definition catalogs need a sidebar. -->
    <ConsoleDashboardSidebar
      v-if="catalogView"
      id="console-navigation"
      class="vitehub-console__nav"
      v-model:open="sidebarOpen"
      :default-size="16"
      :collapsed-size="4"
      :min-size="13"
      :max-size="26"
      :menu="{
        title: itemsTitle,
        description: sectionDetails.description,
      }"
      resizable
    >
      <template #header="{ collapsed }">
        <div v-if="!collapsed" class="vitehub-console__panel-title">
          <span class="min-w-0 flex-1 truncate">{{ sectionDetails.label }}</span>
          <ConsoleTooltip text="Refresh">
            <Button aria-label="Refresh definitions" data-variant="ghost" data-size="xs" data-square :disabled="loading" :aria-busy="loading || undefined" @click="loadDefinitions"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </div>
        <ConsoleTooltip v-else text="Refresh" side="right">
          <Button class="mx-auto" aria-label="Refresh definitions" data-variant="ghost" data-size="xs" data-square :disabled="loading" :aria-busy="loading || undefined" @click="loadDefinitions"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
        </ConsoleTooltip>
      </template>

      <template #default="{ collapsed }">
        <nav class="vitehub-console__section-nav" :class="{ 'is-collapsed': collapsed }" :aria-label="itemsTitle">
          <template v-if="loading && !entries.length">
            <div v-for="index in 4" :key="index" data-slot="skeleton" aria-hidden="true" class="my-0.5 h-11 rounded-md" />
          </template>
          <template v-else-if="entries.length">
            <ConsoleInput
              v-if="!collapsed"
              v-model="search"
              class="mb-1 w-full"
              icon="i-lucide-search"
              :placeholder="`Filter ${sectionDetails.label.toLowerCase()}…`"
              :aria-label="`Filter ${sectionDetails.label}`"
            />
            <ConsoleEmpty
              v-if="!visibleEntries.length"
              variant="naked"
              size="xs"
              icon="i-lucide-search"
              :title="`No match for “${search.trim()}”`"
              description="Try another name."
              :actions="[{ label: 'Clear filter', variant: 'ghost', onClick: clearSearch }]"
             />
            <ConsoleTooltip v-for="entry in visibleEntries" :key="entry.id" :text="entry.id" side="right" :disabled="!collapsed">
              <button
                type="button"
                class="vitehub-console__section-link text-start"
                :class="{ 'is-detailed': !collapsed && entry.detail && showEntryDetail }"
                :aria-current="selectedName === entry.id ? 'true' : undefined"
                :aria-label="collapsed ? entry.id : undefined"
                @click="selectDefinition(entry.id)"
              >
                <Icon v-if="collapsed" :name="sectionDetails.icon" class="vitehub-console__section-icon" aria-hidden="true" />
                <span v-else class="grid min-w-0 gap-0.5">
                  <span class="truncate font-mono text-xs">{{ entry.id }}</span>
                  <span v-if="entry.detail && showEntryDetail" class="truncate text-xs font-normal text-dimmed">{{ entry.detail }}</span>
                </span>
              </button>
            </ConsoleTooltip>
          </template>
          <ConsoleEmpty
            v-else-if="!collapsed && !loading && !error"
            variant="naked"
            size="xs"
            :icon="sectionDetails.icon"
            :title="`No ${sectionDetails.label} Definitions yet`"
            :description="emptyPrompt ? undefined : 'Define one in the project, then reload the Console.'"
           />
        </nav>
      </template>
    </ConsoleDashboardSidebar>

    <ConsoleSearch
      :agents-base="agentsBase"
      :definitions-base="definitionsBase"
      :kv-base="kvBase"
      :search-base="searchBase"
      :sections-base="sectionsBase"
    />

    <ConsoleDashboardPanel
      :id="`${section}-definition`"
    >
      <ConsolePageHeader :title="(catalogView && selectedEntry?.id) || sectionDetails.label" :toggle="catalogView">
        <template #right>
          <span v-if="!rateLimitBase && !workflowBase" class="hidden text-xs text-dimmed sm:inline">Read-only</span>
          <Button
            v-if="canRunSelected && catalogView"
            data-variant="outline"
            data-size="sm"
            :disabled="(Boolean(runningSchedule)) || (runningSchedule === selectedName)"
            :aria-busy="(runningSchedule === selectedName) || undefined"
            @click="runSelectedSchedule"
          >
            <Icon v-if="runningSchedule === selectedName" name="i-lucide-loader-circle" data-slot="spinner" />
            <Icon v-else name="i-lucide-play" data-slot="leadingIcon" />
            <span data-slot="label">Run now</span>
          </Button>
          <ConsoleTooltip v-if="!catalogView" text="Refresh">
            <Button aria-label="Refresh records" data-variant="ghost" data-size="sm" data-square :disabled="loading" :aria-busy="loading || undefined" @click="loadDefinitions"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </template>
      </ConsolePageHeader>

      <!-- The toolbar shows while the records load, so the list does not move down when it arrives. -->
      <ConsolePageToolbar v-if="!catalogView && (records.length || (loading && !content))" width="page">
        <ConsoleInput
          v-model="search"
          :disabled="!records.length"
          class="w-full sm:w-64"
          icon="i-lucide-search"
          :placeholder="`Filter ${sectionDetails.label.toLowerCase()}…`"
          :aria-label="`Filter ${sectionDetails.label}`"
        />
        <ConsoleSelect
          v-for="column in filterColumns"
          :key="column.key"
          :model-value="columnFilters[column.key] ?? anyValue"
          class="w-40"
          :items="filterItems(column)"
          :aria-label="`Filter by ${column.label.toLowerCase()}`"
          @update:model-value="setColumnFilter(column.key, $event)"
        />
        <span v-if="recordsFiltered" class="ms-auto text-xs text-muted tabular-nums" aria-live="polite">{{ visibleRecords.length }} of {{ records.length }}</span>
        <Button v-if="recordsFiltered" data-variant="ghost" data-size="sm" @click="clearRecordFilters"><span data-slot="label">Clear filters</span></Button>
      </ConsolePageToolbar>

      <!-- Only the load state is announced. A live region around the whole list would read every refreshed row. -->
      <!-- Mount empty so assistive technology registers the status before its text changes. -->
      <p class="sr-only" role="status">{{ hasMounted && loading && !content ? "Loading…" : "" }}</p>
      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div v-if="loading && !content" class="vitehub-console-page grid gap-3" aria-busy="true">
          <div data-slot="skeleton" aria-hidden="true" class="h-4 w-40" />
          <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="h-9 w-full" />
        </div>
        <template v-else-if="!catalogView">
          <ConsoleState v-if="error" :error="error" :title="`Couldn't load ${sectionDetails.label}`" :retry="loadDefinitions" />
          <!-- Without rows, the empty state takes the free height above the notice, so it sits in the middle of the pane. -->
          <main v-else class="vitehub-console-page grid flex-1 gap-4" :class="visibleRecords.length ? 'content-start' : 'grid-rows-[1fr_auto]'">
            <ConsoleState
              v-if="!records.length && emptyPrompt"
              class="py-16"
              :icon="sectionDetails.icon"
              :title="`No ${sectionDetails.label} yet`"
              :prompt="emptyPrompt"
              :docs="emptyDocs"
            />
            <ConsoleEmpty
              v-else-if="!records.length"
              variant="naked"
              class="py-16"
              :icon="sectionDetails.icon"
              :title="`No ${sectionDetails.label} yet`"
              description="Records show here when the application creates them."
             />
            <ConsoleEmpty
              v-else-if="!visibleRecords.length"
              variant="naked"
              class="py-16"
              icon="i-lucide-search"
              :title="`No matching ${sectionDetails.label.toLowerCase()}`"
              :description="search.trim() ? `Nothing matches “${search.trim()}”.` : 'Nothing matches this filter.'"
              :actions="[{ label: 'Clear filters', color: 'neutral', variant: 'outline', onClick: clearRecordFilters }]"
             />
            <section v-else class="overflow-x-auto rounded-lg border border-default" :aria-label="sectionDetails.label">
              <table class="w-full text-left text-[13px]">
                <thead>
                  <tr class="border-b border-default bg-elevated/30">
                    <th v-for="column in recordColumns" :key="column.key" class="h-9 whitespace-nowrap px-3 text-xs font-medium text-muted" scope="col">
                      {{ column.label }}
                    </th>
                    <th v-if="recordLinks" class="w-12 px-3" scope="col"><span class="sr-only">Link</span></th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="row in visibleRecords"
                    :key="row.id"
                    class="relative h-11 border-b border-default last:border-b-0 hover:bg-elevated"
                    :class="{ 'bg-elevated': row.id === selectedName }"
                    :aria-selected="row.id === selectedName"
                  >
                    <td v-for="(column, index) in recordColumns" :key="column.key" class="max-w-80 truncate px-3 py-2 align-middle" :class="index ? 'text-muted' : 'text-highlighted'">
                      <!-- The first cell holds the row's button, and its overlay makes the whole row clickable. -->
                      <button
                        v-if="!index"
                        type="button"
                        class="rounded-md text-start font-medium after:absolute after:inset-0"
                        @click="selectRecord(row.id)"
                      >
                        {{ row.cells[column.key] || row.id }}
                      </button>
                      <ConsoleValue v-else :value="row.cells[column.key] || ''" />
                    </td>
                    <td v-if="recordLinks" class="px-2 text-end">
                      <ConsoleTooltip v-if="row.link" :text="row.link.label">
                        <a
                          data-slot="button"
                          class="relative"
                          :aria-label="`${row.link.label}: ${recordTitle(row)}`"
                          data-variant="ghost"
                          data-size="xs"
                          data-square
                          :href="row.link.href"
                          target="_blank"
                          rel="noopener"
                        >
                          <Icon name="i-lucide-arrow-up-right" data-slot="leadingIcon" />
                        </a>
                      </ConsoleTooltip>
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>
            <p class="flex gap-2 text-xs leading-relaxed text-pretty text-muted">
              <Icon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <ConsoleSetupHint :hint="{ message: sectionDetails.view.notice }" />
            </p>
          </main>
        </template>
        <!-- The page shows a load failure, as the record table does. The sidebar has no room for its details. -->
        <ConsoleState v-else-if="error" :error="error" :title="`Couldn't load ${sectionDetails.label}`" :retry="loadDefinitions" />
        <ConsoleState
          v-else-if="!entries.length && !loading && emptyPrompt"
          class="py-16"
          :icon="sectionDetails.icon"
          :title="`No ${sectionDetails.label} yet`"
          description="Each definition of the app shows here with its fields."
          :prompt="emptyPrompt"
          :docs="emptyDocs"
        />
        <ConsoleEmpty
          v-else-if="!selectedDefinition"
          variant="naked"
          class="flex-1 py-16"
          :icon="sectionDetails.icon"
          title="No definition selected"
          :description="entries.length ? 'Choose one from the sidebar to see its metadata.' : 'Nothing to show yet.'"
         />
        <ConsoleWorkspaceBrowser
          v-else-if="workspaceBrowser && workspaceFilesBase"
          class="min-h-0 flex-1"
          :base="workspaceFilesBase"
          :name="selectedDefinition.name"
        />
        <main v-else class="vitehub-console-page grid gap-8">
          <header class="grid gap-3">
            <dl class="flex flex-wrap gap-x-10 gap-y-3">
              <div class="grid min-w-0 gap-1">
                <dt class="text-xs text-dimmed">Source</dt>
                <dd class="text-[13px] text-highlighted">{{ sourceLabel(selectedDefinition.source) }}</dd>
              </div>
              <div class="grid min-w-0 gap-1">
                <dt class="text-xs text-dimmed">File</dt>
                <dd class="break-all font-mono text-xs leading-5 text-highlighted">{{ selectedDefinition.file }}</dd>
              </div>
            </dl>
            <div v-if="selectedRun" class="grid gap-1" role="status">
              <Status :label="runStatus(selectedRun).label" :tone="runStatus(selectedRun).tone" :pulse="runStatus(selectedRun).pending" />
              <p v-if="consoleScheduleRunDescription(selectedRun)" class="ps-3.5 text-xs text-muted tabular-nums">{{ consoleScheduleRunDescription(selectedRun) }}</p>
            </div>
          </header>
          <ConsolePropertyList v-if="selectedDefinition.fields.length" title="Configuration" :items="selectedDefinition.fields" />
          <ConsoleRateLimit v-if="rateLimitBase" :base="rateLimitBase" :name="selectedDefinition.name" :read-only="sectionReadOnly" />
          <ConsoleWorkflowActions v-if="workflowBase && selectedDefinition" :base="workflowBase" :can-resume="registeredOperations.includes('workflow.resume')" :can-start="registeredOperations.includes('workflow.start')" :workflow="selectedDefinition.name" />
          <p class="flex gap-2 text-xs leading-relaxed text-pretty text-muted">
            <Icon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <ConsoleSetupHint :hint="{ message: sectionDetails.view.notice }" />
          </p>
        </main>
      </div>
    </ConsoleDashboardPanel>
    <ConsoleDialog
      v-if="!catalogView"
      v-model:open="recordOpen"
      sheet
      :title="selectedRecord ? recordTitle(selectedRecord) : sectionDetails.label"
      :description="selectedRecord?.id"
      :ui="{ content: 'sm:max-w-xl', description: 'font-mono text-xs' }"
    >
      <template #body>
        <article v-if="selectedRecord" class="grid gap-6">
          <div v-if="canRunSelected || selectedRun" class="flex flex-wrap items-start justify-between gap-3">
            <div v-if="selectedRun" class="grid gap-1" role="status">
              <Status :label="runStatus(selectedRun).label" :tone="runStatus(selectedRun).tone" :pulse="runStatus(selectedRun).pending" />
              <p v-if="consoleScheduleRunDescription(selectedRun)" class="ps-3.5 text-xs text-muted tabular-nums">{{ consoleScheduleRunDescription(selectedRun) }}</p>
            </div>
            <Button
              v-if="canRunSelected"
              class="ms-auto"
              data-variant="outline"
              data-size="sm"
              :disabled="(Boolean(runningSchedule)) || (runningSchedule === selectedName)"
              :aria-busy="(runningSchedule === selectedName) || undefined"
              @click="runSelectedSchedule"
            >
              <Icon v-if="runningSchedule === selectedName" name="i-lucide-loader-circle" data-slot="spinner" />
              <Icon v-else name="i-lucide-play" data-slot="leadingIcon" />
              <span data-slot="label">Run now</span>
            </Button>
          </div>
          <a
            v-if="selectedRecord.link"
            data-slot="button"
            class="justify-self-start"
            data-variant="outline"
            data-size="sm"
            :href="selectedRecord.link.href"
            target="_blank"
            rel="noopener"
          >
            <span data-slot="label">{{ selectedRecord.link.label }}</span>
            <Icon name="i-lucide-arrow-up-right" data-slot="trailingIcon" />
          </a>
          <ConsoleSection v-if="selectedRecord.activity?.length" :level="3" title="Activity" :count="selectedRecord.activity.length">
            <ol class="grid gap-4">
              <li v-for="(entry, index) in selectedRecord.activity" :key="index" class="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 gap-y-0.5">
                <ConsoleAvatar :text="consoleInitials(entry.author)" :alt="entry.author" size="xs" class="row-span-2" />
                <p class="flex min-w-0 items-baseline gap-2">
                  <span class="truncate text-[13px] font-medium text-highlighted">{{ entry.author }}</span>
                  <span class="shrink-0 text-xs text-muted"><ConsoleRelativeTime :value="entry.at" /></span>
                </p>
                <p class="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-pretty text-default">{{ entry.text }}</p>
              </li>
            </ol>
          </ConsoleSection>
          <ConsolePropertyList :title="selectedRecord.activity?.length ? 'Details' : 'Fields'" :items="selectedRecord.fields" />
        </article>
      </template>
    </ConsoleDialog>
</template>
