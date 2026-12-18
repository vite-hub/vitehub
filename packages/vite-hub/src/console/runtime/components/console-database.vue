<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { CopyButton } from "@vite-hub/ui";
import { useMediaQuery, useTimeoutFn } from "@vueuse/core";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { ConsoleDatabaseCell } from "./console-database-model";
import { ConsoleRequestError, requestConsole } from "../client/request";
import { queryChoice, queryInteger, queryText, useConsoleQuery } from "../client/route-query";
import { resolveConsoleRouteName } from "../console-route";
import { rememberConsoleSection } from "../sections";
import { useConsoleToast } from "../client/toast";
import { consoleDatabaseNumericColumns, consoleDatabaseRequestQuery, consoleDatabaseRowFields, consoleDatabaseRowJson, consoleSchemaLayout, consoleSchemaLines, consoleSchemaTableHeight, parseConsoleDatabase } from "./console-database-model";
import ConsoleDatabaseGrid from "./console-database-grid.vue";
import { subscribeConsoleNavigation } from "../client/sections";
import ConsoleDatabaseEvents from "./console-database-events.vue";
import ConsoleEmpty from "./console-empty.vue";
import ConsolePageToolbar from "./console-page-toolbar.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleSectionToggle from "./console-section-toggle.vue";
import ConsoleSidebarTrigger from "./console-sidebar-trigger.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import ConsoleDashboardSidebar from "./console-dashboard-sidebar.vue";
import type { ConsoleMenuItem } from "./console-overlay";

const props = defineProps<{
  agentsBase: string;
  databaseBase: string;
  definitionsBase: string;
  kvBase: string;
  searchBase: string;
  sectionsBase: string;
  view: "data" | "schema";
}>();

const route = useRoute();
const router = useRouter();
const dataRouteName = "vitehub-console-databases";
const schemaRouteName = "vitehub-console-databases-schema";
const toast = useConsoleToast();
const sidebarOpen = ref(false);
const tableFilter = ref("");
const tableSearchFrom = 8;
const eventsOpen = ref(false);
const operations = ref<readonly string[]>([]);
const { dir: direction, offset, q: filter, sort } = useConsoleQuery({
  dir: queryChoice(["asc", "desc"], "asc"),
  offset: queryInteger(0, { history: "push" }),
  q: queryText(),
  sort: queryText(),
}, {
  active: current => [dataRouteName, schemaRouteName]
    .some(name => current.name === resolveConsoleRouteName(current.name, name)),
});
const search = computed(() => filter.value.trim());
const database = ref<ReturnType<typeof parseConsoleDatabase>>();
const loading = ref(true);
const error = ref<unknown>();
const openRow = ref<Record<string, ConsoleDatabaseCell>>();
const openRowIndex = computed(() => {
  const index = openRow.value ? database.value?.rows.indexOf(openRow.value) ?? -1 : -1;
  return index < 0 ? undefined : index;
});
let request: AbortController | undefined;
const { start: scheduleFilter, stop: cancelFilter } = useTimeoutFn(loadDatabase, 250, { immediate: false });
const defaultSort = "__vitehub_default__";
const serverSearchLimit = 512;

const routeDatabase = computed(() =>
  Array.isArray(route.params.database) ? route.params.database[0] : route.params.database,
);
const routeTable = computed(() => {
  const value = Array.isArray(route.params.table) ? route.params.table[0] : route.params.table;
  return value;
});
const selectedTable = computed(
  () =>
    database.value?.tables.find((table) => table.name === database.value?.table) ??
    database.value?.tables.find((table) => table.name === routeTable.value) ??
    database.value?.tables[0],
);
const numericColumns = computed(() => consoleDatabaseNumericColumns(database.value?.rows ?? []));
const tableRows = computed(() =>
  (database.value?.rows ?? []).map((row) =>
    Object.fromEntries(
      (selectedTable.value?.columns ?? []).map((column) => {
        const cell = row[column.key];
        return [column.key, cell && cell.kind !== "null" ? `${cell.value}${cell.truncated ? "…" : ""}` : null];
      }),
    ),
  ),
);
const rowFields = computed(() =>
  openRow.value && selectedTable.value ? consoleDatabaseRowFields(selectedTable.value, openRow.value) : [],
);
const rowTitle = computed(() => {
  const key = rowFields.value.find((field) => field.column.primary && !field.null);
  return key?.text ?? "Row";
});
const rowOpen = computed({
  get: () => Boolean(openRow.value),
  set: (open: boolean) => {
    if (!open) openRow.value = undefined;
  },
});
const shownTables = computed(() => {
  const tables = database.value?.tables ?? [];
  const text = tableFilter.value.trim().toLowerCase();
  if (tables.length < tableSearchFrom) return tables;
  return tables.filter((table) => table.name.toLowerCase().includes(text));
});
const databaseItems = computed(() =>
  (database.value?.databases ?? []).map((name) => ({ label: name, value: name })),
);
const sortItems = computed(() => [
  { label: "Default order", value: defaultSort },
  ...(selectedTable.value?.columns ?? []).map((column) => ({
    label: column.name,
    value: column.key,
  })),
]);
const pageStart = computed(() => (database.value?.total ? database.value.offset + 1 : 0));
const pageEnd = computed(() =>
  database.value
    ? Math.min(database.value.offset + database.value.rows.length, database.value.total)
    : 0,
);
const pageLabel = computed(() => {
  const page = database.value;
  return page && !stalePage.value ? `Page ${Math.floor(page.offset / page.limit) + 1} of ${Math.ceil(page.total / page.limit)}` : undefined;
});
const canGoBack = computed(() => (database.value?.offset ?? 0) > 0);
const paged = computed(() => canGoBack.value || Boolean(database.value && database.value.total > database.value.limit));
const stalePage = computed(() => Boolean(database.value && canGoBack.value && database.value.offset >= database.value.total));
const canGoForward = computed(() =>
  database.value
    ? database.value.offset + database.value.rows.length < database.value.total
    : false,
);
const schemaDiagram = useMediaQuery("(min-width: 640px)");
const schemaSize = computed(() => {
  const tables = database.value?.tables ?? [];
  return {
    height: Math.max(640, ...tables.map((table) => table.position.y + consoleSchemaTableHeight(table) + consoleSchemaLayout.origin)),
    width: Math.max(0, ...tables.map((table) => table.position.x + consoleSchemaLayout.cardWidth + consoleSchemaLayout.gap)),
  };
});
const schemaTables = computed(() => {
  const references = new Map(
    (database.value?.relationships ?? []).map((relationship) => [`${relationship.from.table}.${relationship.from.column}`, relationship.to]),
  );
  return (database.value?.tables ?? []).map((table) => ({
    ...table,
    columns: table.columns.map((column) => ({ ...column, reference: column.foreignKey ?? references.get(`${table.name}.${column.name}`) })),
  }));
});
const schemaLines = computed(() => consoleSchemaLines(database.value?.tables ?? [], database.value?.relationships ?? []));
const hoveredTable = ref<string>();
const focusedTable = ref<string>();
const activeTable = computed(() => hoveredTable.value ?? focusedTable.value);
function lineState(line: (typeof schemaLines.value)[number]): "active" | "faded" | undefined {
  if (!activeTable.value) return undefined;
  return line.from.table === activeTable.value || line.to.table === activeTable.value ? "active" : "faded";
}
function blurTable(event: FocusEvent, name: string): void {
  if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return;
  if (focusedTable.value === name) focusedTable.value = undefined;
}

function routeParams(databaseName: string, table?: string): Record<string, string | undefined> {
  return { database: databaseName, table };
}

async function loadDatabase(): Promise<void> {
  cancelFilter();
  request?.abort();
  if (database.value?.database !== routeDatabase.value) {
    database.value = undefined;
    openRow.value = undefined;
  }
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  try {
    const value = parseConsoleDatabase(
      await requestConsole(props.databaseBase, {
        query: consoleDatabaseRequestQuery({
          database: routeDatabase.value,
          direction: direction.value,
          offset: offset.value,
          search: search.value,
          sort: sort.value,
          table: routeTable.value,
          view: props.view,
        }),
        signal: controller.signal,
      }),
    );
    if (request !== controller) return;
    openRow.value = undefined;
    error.value = undefined;
    if (props.view === "data") {
      const table = value.table ?? value.tables[0]?.name;
      if (value.table || !table) database.value = value;
      if (table && (routeDatabase.value !== value.database || routeTable.value !== table)) {
        await router.replace({
          name: resolveConsoleRouteName(route.name, dataRouteName),
          params: routeParams(value.database, table),
          query: route.query,
        });
      }
    } else {
      database.value = value;
      if (routeDatabase.value !== value.database) {
        await router.replace({
          name: resolveConsoleRouteName(route.name, schemaRouteName),
          params: { database: value.database },
        });
      }
    }
  } catch (requestError) {
    if (
      requestError instanceof Object &&
      "name" in requestError &&
      requestError.name === "AbortError"
    )
      return;
    if (request !== controller) return;
    if (requestError instanceof ConsoleRequestError && requestError.status === 400 && sort.value && !database.value) {
      sort.value = "";
      return;
    }
    error.value = requestError;
  } finally {
    if (request === controller) {
      request = undefined;
      loading.value = false;
    }
  }
}

async function openTable(name: string, replace = false, q?: string): Promise<void> {
  eventsOpen.value = false;
  const databaseName = database.value?.database ?? routeDatabase.value;
  if (!databaseName) return;
  sidebarOpen.value = false;
  if (props.view === "data" && routeDatabase.value === databaseName && routeTable.value === name && q === undefined) return;
  const location = {
    name: resolveConsoleRouteName(route.name, dataRouteName),
    params: routeParams(databaseName, name),
    query: q === undefined ? undefined : { q },
  };
  await (replace ? router.replace(location) : router.push(location));
}

async function openDatabase(value: unknown): Promise<void> {
  if (typeof value !== "string" || value === database.value?.database) return;
  sidebarOpen.value = false;
  await router.push({
    name: resolveConsoleRouteName(route.name, dataRouteName),
    params: routeParams(value),
  });
}

const viewLinks = computed(() => [
  { label: "Schema", icon: "i-lucide-share-2", current: props.view === "schema" && !eventsOpen.value, open: openSchema },
  ...(operations.value.includes("events.deliveries") ? [{ label: "Events", icon: "i-lucide-radio", current: eventsOpen.value, open: openEvents }] : []),
]);
const pageTitle = computed(() => eventsOpen.value ? "Events" : props.view === "schema" ? "Schema" : selectedTable.value?.name || "Database");

function openEvents(): void {
  eventsOpen.value = true;
  sidebarOpen.value = false;
}

async function openSchema(): Promise<void> {
  eventsOpen.value = false;
  const databaseName = database.value?.database ?? routeDatabase.value;
  if (!databaseName) return;
  sidebarOpen.value = false;
  await router.push({
    name: resolveConsoleRouteName(route.name, schemaRouteName),
    params: { database: databaseName },
  });
}

function selectRow(index: number): void {
  openRow.value = database.value?.rows[index];
}

async function copy(text: string, done: string): Promise<void> {
  const copied = await navigator.clipboard?.writeText(text).then(() => true, () => false);
  if (copied) toast.show({ title: done });
  else toast.error("Couldn't copy. Try again.");
}

function filterBy(value: string): void {
  filter.value = value;
  offset.value = 0;
}

function cellMenu(index: number, key?: string): ConsoleMenuItem[] {
  const row = database.value?.rows[index];
  const table = selectedTable.value;
  if (!row || !table) return [];
  const column = table.columns.find((item) => item.key === key);
  const cell = column && row[column.key];
  const value = cell && cell.kind !== "null" && !cell.truncated && cell.value.trim() ? cell.value : undefined;
  const searchable = value !== undefined && value.length <= serverSearchLimit ? value : undefined;
  const reference = searchable === undefined ? undefined : column?.foreignKey;
  return [
    { label: "View row", icon: "i-lucide-panel-right-open", onSelect: () => selectRow(index) },
    ...(value === undefined ? [] : [{ label: "Copy cell", icon: "i-lucide-copy", onSelect: () => void copy(value, "Cell copied") }]),
    ...(Object.values(row).some((item) => item.truncated) ? [] : [{ label: "Copy row as JSON", icon: "i-lucide-braces", onSelect: () => void copy(consoleDatabaseRowJson(table, row), "Row copied") }]),
    ...(searchable === undefined ? [] : [{ label: "Filter by this value", icon: "i-lucide-list-filter", onSelect: () => filterBy(searchable) }]),
    ...(reference ? [{ label: `Open in ${reference.table}`, icon: "i-lucide-arrow-right", onSelect: () => void openTable(reference.table, false, searchable) }] : []),
  ];
}

function setSort(value: unknown): void {
  if (typeof value !== "string") return;
  const nextSort = value === defaultSort ? "" : value;
  if (nextSort === sort.value) return;
  sort.value = nextSort;
  offset.value = 0;
}

function sortByColumn(column: string, nextDirection: "asc" | "desc"): void {
  if (column === sort.value && nextDirection === direction.value) return;
  sort.value = column;
  direction.value = nextDirection;
  offset.value = 0;
}

function toggleDirection(): void {
  direction.value = direction.value === "asc" ? "desc" : "asc";
  offset.value = 0;
}

function movePage(delta: -1 | 1): void {
  const page = database.value;
  if (!page) return;
  offset.value = delta === -1 && stalePage.value
    ? Math.floor(Math.max(0, page.total - 1) / page.limit) * page.limit
    : Math.max(0, page.offset + delta * page.limit);
}

let unsubscribe: (() => void) | undefined;
onMounted(() => {
  unsubscribe = subscribeConsoleNavigation(props.sectionsBase, (navigation) => {
    operations.value = navigation.operations;
    if (!operations.value.includes("events.deliveries")) eventsOpen.value = false;
  });
  rememberConsoleSection("databases");
  void loadDatabase();
});
watch(() => route.fullPath, () => { eventsOpen.value = false; });
watch([routeDatabase, routeTable, () => props.view, search, sort, direction, offset], (
  [name, table, view, query], [oldName, oldTable, oldView, oldQuery],
) => {
  if (name !== oldName || table !== oldTable || view !== oldView) openRow.value = undefined;
  else if (query !== oldQuery && offset.value === 0) {
    scheduleFilter();
    return;
  }
  void loadDatabase();
});
onBeforeUnmount(function unsubscribeNavigation() {
  unsubscribe?.();
});
onBeforeUnmount(() => request?.abort());
</script>

<template>
    <ConsoleDashboardSidebar
      id="console-navigation"
      class="vitehub-console__nav"
      v-model:open="sidebarOpen"
      :default-size="16"
      :collapsed-size="4"
      :min-size="13"
      :max-size="26"
      resizable
    >
      <template #header="{ collapsed }">
        <div v-if="!collapsed" class="vitehub-console__panel-title">
          <span class="flex min-w-0 flex-1 items-baseline gap-2">
            <span class="truncate">Database</span>
            <span v-if="database && database.databases.length <= 1" class="truncate font-mono text-xs font-normal text-dimmed">{{ database.database }}</span>
          </span>
          <ConsoleTooltip text="Refresh">
            <Button aria-label="Refresh database" data-variant="ghost" data-size="xs" data-square :disabled="loading" :aria-busy="loading || undefined" @click="loadDatabase"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </div>
      </template>

      <template #default="{ collapsed }">
        <div v-if="!collapsed && database && database.databases.length > 1" class="px-2 pb-2">
          <ConsoleSelect
            :model-value="database.database"
            :items="databaseItems"
            class="w-full"
            aria-label="Database"
            @update:model-value="openDatabase"
          />
        </div>
        <div v-if="!collapsed && database && database.tables.length >= tableSearchFrom" class="px-2 pb-2">
          <ConsoleInput
            v-model="tableFilter"
            class="w-full"
            icon="i-lucide-search"
            placeholder="Search tables…"
            aria-label="Search tables"
            @keydown.enter="shownTables[0] && openTable(shownTables[0].name)"
          />
        </div>
        <nav class="vitehub-console__section-nav" :class="{ 'is-collapsed': collapsed }" aria-label="Database tables">
          <!-- The views of the database come first, as the pages of a section do. They stay when the tables do not load. -->
          <ConsoleTooltip v-for="link in viewLinks" :key="link.label" :text="link.label" :disabled="!collapsed" side="right">
            <button
              type="button"
              class="vitehub-console__section-link"
              :aria-current="link.current ? 'page' : undefined"
              :aria-label="collapsed ? link.label : undefined"
              @click="link.open"
            >
              <Icon :name="link.icon" class="vitehub-console__section-icon" aria-hidden="true" />
              <span v-if="!collapsed" class="min-w-0 flex-1 truncate text-start">{{ link.label }}</span>
            </button>
          </ConsoleTooltip>
          <template v-if="loading && !database">
            <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="my-0.5 h-8 rounded-md" />
          </template>
          <template v-else-if="database">
            <p v-if="!collapsed" class="vitehub-console__section-heading">Tables</p>
            <p v-if="!collapsed && database.tables.length && !shownTables.length" class="px-2 py-1.5 text-xs text-muted">No table matches “{{ tableFilter.trim() }}”.</p>
            <ConsoleTooltip v-for="table in collapsed ? database.tables : shownTables" :key="table.name" :text="table.name" :disabled="!collapsed" side="right">
              <button
                type="button"
                class="vitehub-console__section-link"
                :aria-current="view === 'data' && !eventsOpen && selectedTable?.name === table.name ? 'page' : undefined"
                :aria-label="collapsed ? table.name : undefined"
                @click="openTable(table.name)"
              >
                <Icon name="i-lucide-table" class="vitehub-console__section-icon" aria-hidden="true" />
                <span v-if="!collapsed" class="min-w-0 flex-1 truncate text-start font-mono text-xs">{{ table.name }}</span>
              </button>
            </ConsoleTooltip>
          </template>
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

    <ConsoleDashboardPanel id="database-inspector">
      <!-- The sidebar names the open table or view, so the page has no header. A narrow screen has no sidebar column, so a bar opens it. -->
      <h1 class="sr-only">{{ pageTitle }}</h1>
      <div class="flex h-(--ui-header-height) shrink-0 items-center border-b border-default px-3 lg:hidden">
        <span class="contents max-sm:hidden"><ConsoleSidebarTrigger /></span>
        <ConsoleSectionToggle :title="pageTitle" />
      </div>

      <ConsoleDatabaseEvents v-if="eventsOpen" :operations="operations" />
      <ConsoleState v-else-if="error" :error="error" title="Couldn't load the database" :retry="loadDatabase" />
      <div v-else-if="loading && !database" class="grid content-start gap-2 p-4" aria-busy="true">
        <div data-slot="skeleton" aria-hidden="true" class="h-8 w-64" />
        <div v-for="index in 8" :key="index" data-slot="skeleton" aria-hidden="true" class="h-9 w-full" />
      </div>

      <ConsoleEmpty
        v-else-if="database && !database.tables.length"
        variant="naked"
        icon="i-lucide-table"
        title="No tables yet"
        description="Tables show here after a migration creates them."
        class="min-h-0 flex-1"
      />

      <main
        v-else-if="database && view === 'data' && selectedTable"
        class="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <!-- As tall as the header of the sidebar, so the two lines meet. -->
        <ConsolePageToolbar class="lg:min-h-(--ui-header-height)">
          <ConsoleInput
            v-model="filter"
            class="w-full sm:w-64"
            @update:model-value="offset = 0"
            icon="i-lucide-search"
            :placeholder="`Filter ${selectedTable.name}…`"
            aria-label="Filter rows"
          />
          <div class="ms-auto flex items-center gap-1.5">
            <ConsoleSelect
              :model-value="sort || defaultSort"
              :items="sortItems"
              class="w-40"
              aria-label="Sort column"
              @update:model-value="setSort"
            />
            <ConsoleTooltip :text="direction === 'asc' ? 'Sort descending' : 'Sort ascending'">
              <Button
                :aria-label="direction === 'asc' ? 'Sort descending' : 'Sort ascending'"
                :aria-description="direction === 'asc' ? 'Now ascending' : 'Now descending'"
                data-variant="ghost"
                data-size="sm"
                data-square
                @click="toggleDirection"
              >
                <Icon :name="direction === 'asc' ? 'i-lucide-arrow-up-narrow-wide' : 'i-lucide-arrow-down-wide-narrow'" data-slot="leadingIcon" />
              </Button>
            </ConsoleTooltip>
          </div>
        </ConsolePageToolbar>

        <ConsoleDatabaseGrid
          :columns="selectedTable.columns"
          :direction="direction"
          :empty-text="stalePage && database.total ? 'This page has no rows.' : database.search ? `No rows match “${database.search}”.` : 'This table has no rows yet.'"
          :loading="loading"
          :numeric-columns="numericColumns"
          :rows="tableRows"
          :selected="openRowIndex"
          :sort="sort"
          :cell-menu="cellMenu"
          @select="selectRow"
          @sort="sortByColumn"
        >
          <template v-if="stalePage && database.total" #empty>
            <Button data-variant="outline" data-size="sm" class="mt-3" @click="offset = 0">Go to the first page</Button>
          </template>
          <template v-else-if="database.search" #empty>
            <Button data-variant="outline" data-size="sm" class="mt-3" @click="filterBy('')">Clear the filter</Button>
          </template>
        </ConsoleDatabaseGrid>
        <footer class="flex h-10 shrink-0 items-center gap-3 border-t border-default px-4 text-xs text-muted tabular-nums">
          <span v-if="database.total">{{ stalePage ? 0 : `${pageStart}–${pageEnd}` }} of {{ database.total }} {{ database.total === 1 ? "row" : "rows" }}</span>
          <span v-else>0 rows</span>
          <div v-if="paged" class="ml-auto flex items-center gap-0.5">
            <span v-if="pageLabel" class="me-1.5">{{ pageLabel }}</span>
            <ConsoleTooltip text="Previous page">
              <Button aria-label="Previous page" data-variant="ghost" data-size="xs" data-square :disabled="!canGoBack || loading" @click="movePage(-1)"><Icon name="i-lucide-chevron-left" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleTooltip text="Next page">
              <Button aria-label="Next page" data-variant="ghost" data-size="xs" data-square :disabled="!canGoForward || loading" @click="movePage(1)"><Icon name="i-lucide-chevron-right" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
          </div>
        </footer>
      </main>

      <main
        v-else-if="database && view === 'schema'"
        class="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div class="schema-scroll min-h-0 flex-1 overflow-auto bg-elevated/20">
          <div
            class="schema-canvas relative"
            :style="{ '--schema-card-width': `${consoleSchemaLayout.cardWidth}px`, height: `${schemaSize.height}px`, width: `${schemaSize.width}px` }"
          >
            <svg class="schema-lines pointer-events-none absolute inset-0 size-full" aria-hidden="true">
              <g
                v-for="line in schemaLines"
                :key="line.id"
                class="schema-line"
                :data-state="lineState(line)"
              >
                <path :d="line.d" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.25" />
                <circle :cx="line.from.x" :cy="line.from.y" r="2" />
              </g>
            </svg>
            <section
              v-for="table in schemaTables"
              :key="table.name"
              class="schema-table absolute w-(--schema-card-width) rounded-lg border bg-default"
              :class="activeTable === table.name ? 'border-accented' : 'border-default'"
              :style="{ left: `${table.position.x}px`, top: `${table.position.y}px` }"
              @pointerenter="hoveredTable = table.name"
              @pointerleave="hoveredTable = undefined"
              @focusin="focusedTable = table.name"
              @focusout="blurTable($event, table.name)"
            >
              <button
                class="flex h-10 w-full items-center gap-2 rounded-t-md border-b border-default px-3 text-left hover:bg-elevated"
                type="button"
                :aria-label="`Open ${table.name} rows`"
                data-focus-inset
                :data-touch-exact="schemaDiagram || undefined"
                @click="openTable(table.name)"
              >
                <Icon name="i-lucide-table" class="size-3.5 shrink-0 text-dimmed" />
                <span class="min-w-0 flex-1 truncate font-mono text-xs font-medium text-highlighted">{{ table.name }}</span>
                <Icon name="i-lucide-arrow-right" class="size-3.5 shrink-0 text-dimmed" />
              </button>
              <ul>
                <li
                  v-for="column in table.columns"
                  :key="column.key"
                  class="flex items-center gap-x-1.5 border-b border-muted px-2.5 last:border-b-0 max-sm:min-h-7 max-sm:flex-wrap max-sm:py-1 sm:h-7"
                >
                  <Icon
                    v-if="column.primary"
                    name="i-lucide-key-round"
                    class="size-3 shrink-0 text-dimmed"
                    aria-hidden="true"
                  />
                  <Icon
                    v-else-if="column.reference"
                    name="i-lucide-link"
                    class="size-3 shrink-0 text-dimmed"
                    aria-hidden="true"
                  />
                  <span v-else class="size-3 shrink-0" />
                  <span class="min-w-0 flex-1 font-mono text-xs text-toned max-sm:break-all sm:truncate">{{ column.name }}</span>
                  <span v-if="column.primary" class="sr-only">Primary key</span>
                  <span class="font-mono text-xs text-dimmed">{{ column.type }}</span>
                  <span
                    v-if="column.reference"
                    class="basis-full ps-[1.125rem] font-mono text-xs break-all text-dimmed sm:sr-only"
                  >References {{ column.reference.table }}.{{ column.reference.column }}</span>
                </li>
              </ul>
            </section>
          </div>
        </div>
      </main>
    </ConsoleDashboardPanel>
    <ConsoleDialog
      v-model:open="rowOpen"
      sheet
      :title="rowTitle"
      :description="selectedTable ? `${selectedTable.name} · ${database?.database}` : undefined"
      :ui="{ content: 'sm:max-w-xl' }"
    >
      <template #body>
        <dl class="divide-y divide-default">
          <div v-for="field in rowFields" :key="field.column.key" class="group grid gap-1 py-2.5 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)] sm:gap-4">
            <dt class="grid min-w-0 content-start gap-0.5">
              <span class="flex min-w-0 items-center gap-1.5 font-mono text-xs text-toned">
                <span class="truncate" :title="field.column.name">{{ field.column.name }}</span>
                <Icon v-if="field.column.primary" name="i-lucide-key-round" class="size-3 shrink-0 text-dimmed" aria-label="Primary key" />
                <Icon v-else-if="field.column.foreignKey" name="i-lucide-link" class="size-3 shrink-0 text-dimmed" :aria-label="`References ${field.column.foreignKey.table}`" />
              </span>
              <span class="font-mono text-xs text-dimmed">{{ field.column.type }}</span>
            </dt>
            <dd class="flex min-w-0 items-start gap-2">
              <span v-if="field.null" class="flex-1 font-mono text-xs leading-5 italic text-dimmed">NULL</span>
              <div v-else class="grid min-w-0 flex-1 gap-1">
                <pre class="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-highlighted">{{ field.text }}</pre>
                <p v-if="field.truncated" class="text-xs text-muted">The Console shows only the start of this value.</p>
              </div>
              <ConsoleTooltip v-if="!field.null" text="Copy">
                <CopyButton
                  class="-my-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                  :value="field.text"
                  :aria-label="`Copy ${field.column.name}`"
                  size="xs"
                />
              </ConsoleTooltip>
            </dd>
          </div>
        </dl>
      </template>
    </ConsoleDialog>
</template>

<style scoped>
.schema-scroll {
  background-image: radial-gradient(
    color-mix(in oklab, var(--border) 72%, transparent) 0.65px,
    transparent 0.65px
  );
  background-size: 16px 16px;
}

.schema-line {
  stroke: var(--ui-text-dimmed);
  fill: var(--ui-text-dimmed);
  transition: opacity 150ms ease-out, stroke 150ms ease-out, fill 150ms ease-out;
}

.schema-line[data-state="active"] {
  stroke: var(--ui-text-highlighted);
  fill: var(--ui-text-highlighted);
}

.schema-line[data-state="faded"] {
  opacity: 0.25;
}

@media (prefers-reduced-motion: reduce) {
  .schema-line {
    transition: none;
  }
}

@media (width < 640px) {
  .schema-canvas {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    height: auto !important;
    min-width: 100%;
    gap: 0.75rem;
    padding: 0.75rem;
    width: 100% !important;
  }

  .schema-lines {
    display: none;
  }

  .schema-table {
    position: static;
    width: 100%;
  }
}
</style>
