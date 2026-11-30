<script setup lang="ts">
import type { TableColumn, TableRow } from "@nuxt/ui";
import { CopyButton } from "@vite-hub/ui";
import { useEventListener, useMediaQuery, useResizeObserver } from "@vueuse/core";
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { ConsoleDatabaseCell } from "./console-database-model";
import { ConsoleRequestError, requestConsole } from "../client/request";
import { queryChoice, queryInteger, queryText, useConsoleQuery } from "../client/route-query";
import { resolveConsoleRouteName } from "../console-route";
import { rememberConsoleSection } from "../sections";
import { consoleDatabaseNumericColumns, consoleDatabaseRequestQuery, consoleDatabaseRowFields, consoleSchemaLayout, consoleSchemaLines, consoleSchemaTableHeight, parseConsoleDatabase } from "./console-database-model";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePageToolbar from "./console-page-toolbar.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";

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
const sidebarOpen = ref(false);
// The filter, sort, and page live in the URL, so a reload or a shared link opens the same rows.
const { dir: direction, offset, q: filter, sort } = useConsoleQuery({
  dir: queryChoice(["asc", "desc"], "asc"),
  offset: queryInteger(0, { history: "push" }),
  q: queryText(),
  sort: queryText(),
}, {
  active: current => [dataRouteName, schemaRouteName]
    .some(name => current.name === resolveConsoleRouteName(current.name, name)),
});
const appliedSearch = ref(filter.value.trim());
const database = ref<ReturnType<typeof parseConsoleDatabase>>();
const loading = ref(true);
const error = ref<unknown>();
/** The row open in the drawer. Grid cells cut long values, so the drawer shows each value in full. */
const openRow = ref<Record<string, ConsoleDatabaseCell>>();
let request: AbortController | undefined;
let filterTimer: ReturnType<typeof setTimeout> | undefined;
const defaultSort = "__vitehub_default__";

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
// Numbers align right, so digits of the same place line up down the column.
const numericColumns = computed(() => consoleDatabaseNumericColumns(database.value?.rows ?? []));
// SQL NULL renders as a dimmed italic marker, so it does not look like the text "NULL".
const columns = computed<TableColumn<Record<string, string | null>>[]>(() =>
  (selectedTable.value?.columns ?? []).map((column, index) => ({
    accessorKey: column.key,
    header: column.name,
    ...(numericColumns.value.has(column.key) ? { meta: { class: { td: "text-right tabular-nums", th: "text-right" } } } : {}),
    cell: ({ getValue, row }) => {
      const value = getValue<string | null>();
      const text = value === null ? h("span", { class: "italic text-dimmed" }, "NULL") : h("span", { title: value }, value);
      if (index > 0) return text;
      return h("button", {
        type: "button",
        class: "group/open inline-flex max-w-full items-center gap-1 rounded-sm text-start text-highlighted",
        "aria-label": value === null ? "View row" : `View row ${value}`,
        "data-focus-inset": "",
        "data-touch-exact": "",
        onClick: (event: Event) => {
          event.stopPropagation();
          openRow.value = database.value?.rows[row.index];
        },
      }, [
        h("span", { class: "truncate" }, [text]),
        h(Icon, {
          name: "i-lucide-panel-right-open",
          class: "size-3.5 shrink-0 text-dimmed opacity-0 group-hover/row:opacity-100 group-focus-visible/open:opacity-100 pointer-coarse:opacity-100",
          "aria-hidden": "true",
        }),
      ]);
    },
  })),
);
const table = useTemplateRef<{ $el?: HTMLElement }>("table");
const moreColumns = ref(false);
function measureColumns(): void {
  const element = table.value?.$el;
  moreColumns.value = Boolean(element && element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
}
useEventListener(() => table.value?.$el, "scroll", measureColumns, { passive: true });
useResizeObserver(() => table.value?.$el, measureColumns);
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
// The primary key names the row. A row without one reads "Row".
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

/** Another table or database opens with the filter, sort, and page of its URL. */
function resetTableState(): void {
  if (filterTimer) {
    clearTimeout(filterTimer);
    filterTimer = undefined;
  }
  openRow.value = undefined;
  appliedSearch.value = filter.value.trim();
}

async function loadDatabase(): Promise<void> {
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
          search: appliedSearch.value,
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
      // An answer without a table has no rows. The skeleton stays until the first table's rows arrive, instead of an
      // empty table that fills a moment later.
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
    // A link can name a column that the table no longer has. The rows then load in the default order.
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

async function openTable(name: string, replace = false): Promise<void> {
  const databaseName = database.value?.database ?? routeDatabase.value;
  if (!databaseName) return;
  sidebarOpen.value = false;
  if (props.view === "data" && routeDatabase.value === databaseName && routeTable.value === name) return;
  const location = {
    name: resolveConsoleRouteName(route.name, dataRouteName),
    params: routeParams(databaseName, name),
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

// The view tabs follow the route: choosing one navigates, and the route sets the selected tab.
const viewItems = computed(() => [
  { label: "Data", value: "data", icon: "i-lucide-table", disabled: !selectedTable.value },
  { label: "Schema", value: "schema", icon: "i-lucide-share-2" },
]);

function selectView(value: string | number): void {
  if (value === "schema") void openSchema();
  else if (selectedTable.value) void openTable(selectedTable.value.name);
}

async function openSchema(): Promise<void> {
  const databaseName = database.value?.database ?? routeDatabase.value;
  if (!databaseName) return;
  sidebarOpen.value = false;
  await router.push({
    name: resolveConsoleRouteName(route.name, schemaRouteName),
    params: { database: databaseName },
  });
}

function selectRow(_event: Event, row: TableRow<Record<string, string | null>>): void {
  openRow.value = database.value?.rows[row.index];
}

function applyFilter(): void {
  if (filterTimer) clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    const value = filter.value.trim();
    if (value === appliedSearch.value) return;
    appliedSearch.value = value;
  }, 250);
}

function setSort(value: unknown): void {
  if (typeof value !== "string") return;
  const nextSort = value === defaultSort ? "" : value;
  if (nextSort === sort.value) return;
  sort.value = nextSort;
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

onMounted(() => {
  rememberConsoleSection("databases");
  void loadDatabase();
});
watch(filter, applyFilter);
watch([tableRows, columns], () => void nextTick(measureColumns));
watch([routeDatabase, routeTable, () => props.view], resetTableState);
// Back and Forward change the URL state without the controls, so the rows load again for any change.
watch([routeDatabase, routeTable, () => props.view, appliedSearch, sort, direction, offset], () => void loadDatabase());
onBeforeUnmount(() => {
  request?.abort();
  if (filterTimer) clearTimeout(filterTimer);
});
</script>

<template>
    <UDashboardSidebar
      id="console-navigation"
      class="vitehub-console__nav"
      v-model:open="sidebarOpen"
      :default-size="16"
      :collapsed-size="4"
      :min-size="13"
      :max-size="26"
      :menu="{ title: 'Database' }"
      :ui="{ body: 'gap-0 overflow-hidden p-0' }"
      resizable
    >
      <template #header="{ collapsed }">
        <div v-if="!collapsed" class="vitehub-console__panel-title">
          <span class="min-w-0 flex-1 truncate">Database</span>
          <UTooltip text="Refresh">
            <UButton aria-label="Refresh database" icon="i-lucide-refresh-cw" size="xs" variant="ghost" :loading="loading" @click="loadDatabase" />
          </UTooltip>
        </div>
      </template>

      <template #default="{ collapsed }">
        <div v-if="!collapsed && database && database.databases.length > 1" class="px-2 pb-2">
          <USelect
            :model-value="database.database"
            :items="databaseItems"
            class="w-full"
            aria-label="Database"
            @update:model-value="openDatabase"
          />
        </div>
        <nav class="vitehub-console__section-nav" :class="{ 'is-collapsed': collapsed }" aria-label="Database tables">
          <template v-if="loading && !database">
            <USkeleton v-for="index in 5" :key="index" class="my-0.5 h-8 rounded-md" />
          </template>
          <template v-else-if="database">
            <p v-if="!collapsed" class="vitehub-console__section-heading">Tables</p>
            <UTooltip v-for="table in database.tables" :key="table.name" :text="table.name" :disabled="!collapsed" :content="{ side: 'right' }">
              <button
                type="button"
                class="vitehub-console__section-link"
                :aria-current="view === 'data' && selectedTable?.name === table.name ? 'page' : undefined"
                :aria-label="collapsed ? table.name : undefined"
                @click="openTable(table.name)"
              >
                <Icon name="i-lucide-table" class="vitehub-console__section-icon" aria-hidden="true" />
                <span v-if="!collapsed" class="min-w-0 flex-1 truncate text-start font-mono text-xs">{{ table.name }}</span>
              </button>
            </UTooltip>
            <UEmpty v-if="!collapsed && !database.tables.length" variant="naked" size="xs" icon="i-lucide-table" title="No tables yet" description="Tables show here after a migration creates them." />
          </template>
        </nav>
      </template>
    </UDashboardSidebar>

    <ConsoleSearch
      :agents-base="agentsBase"
      :definitions-base="definitionsBase"
      :kv-base="kvBase"
      :search-base="searchBase"
      :sections-base="sectionsBase"
    />

    <UDashboardPanel id="database-inspector">
      <ConsolePageHeader
        :title="view === 'schema' ? 'Schema' : selectedTable?.name || 'Database'"
        :description="database?.database"
      >
        <template #right>
          <span class="hidden text-xs text-dimmed sm:inline">Read-only</span>
        </template>
        <template #tabs>
          <UTabs :model-value="view" :items="viewItems" :content="false" aria-label="View" @update:model-value="selectView" />
        </template>
      </ConsolePageHeader>

      <ConsoleState v-if="error" :error="error" title="Couldn't load the database" :retry="loadDatabase" />
      <div v-else-if="loading && !database" class="grid content-start gap-2 p-4" aria-busy="true">
        <USkeleton class="h-8 w-64" />
        <USkeleton v-for="index in 8" :key="index" class="h-9 w-full" />
      </div>

      <main
        v-else-if="database && view === 'data' && selectedTable"
        class="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <ConsolePageToolbar>
          <UInput
            v-model="filter"
            class="w-full sm:w-64"
            @update:model-value="offset = 0"
            icon="i-lucide-search"
            :placeholder="`Filter ${selectedTable.name}…`"
            aria-label="Filter rows"
          />
          <div class="ms-auto flex items-center gap-1.5">
            <USelect
              :model-value="sort || defaultSort"
              :items="sortItems"
              class="w-40"
              aria-label="Sort column"
              @update:model-value="setSort"
            />
            <UTooltip :text="direction === 'asc' ? 'Sort descending' : 'Sort ascending'">
              <UButton
                :aria-label="direction === 'asc' ? 'Sort descending' : 'Sort ascending'"
                :aria-description="direction === 'asc' ? 'Now ascending' : 'Now descending'"
                :icon="direction === 'asc' ? 'i-lucide-arrow-up-narrow-wide' : 'i-lucide-arrow-down-wide-narrow'"
                variant="ghost"
                @click="toggleDirection"
              />
            </UTooltip>
          </div>
        </ConsolePageToolbar>

        <!-- UTable's root scrolls, so its sticky header stays in view. A scrolling wrapper would scroll the header away. -->
        <div class="flex min-h-0 flex-1 flex-col">
          <UTable
            ref="table"
            :class="{ 'mask-r-from-[calc(100%-2rem)]': moreColumns }"
            :columns="columns"
            :data="tableRows"
            :loading="loading"
            sticky="header"
            :on-select="selectRow"
            :ui="{
              root: 'min-h-0 flex-1',
              base: 'w-max min-w-full',
              thead: 'bg-default',
              th: 'whitespace-nowrap border-r border-default font-mono font-normal last:border-r-0',
              td: 'max-w-72 truncate whitespace-nowrap border-r border-default font-mono text-xs last:border-r-0',
              tr: 'group/row cursor-pointer border-b border-default hover:bg-elevated',
              empty: 'h-40 border-r-0 text-center text-muted',
            }"
          >
            <template #empty>
              {{ stalePage && database.total ? "This page has no rows." : appliedSearch ? `No rows match “${appliedSearch}”.` : "This table has no rows yet." }}
            </template>
          </UTable>
        </div>
        <footer class="flex h-10 shrink-0 items-center gap-3 border-t border-default px-4 text-xs text-muted tabular-nums">
          <span v-if="database.total">{{ stalePage ? 0 : `${pageStart}–${pageEnd}` }} of {{ database.total }} {{ database.total === 1 ? "row" : "rows" }}</span>
          <span v-else>0 rows</span>
          <div v-if="paged" class="ml-auto flex items-center gap-0.5">
            <UTooltip text="Previous page">
              <UButton aria-label="Previous page" icon="i-lucide-chevron-left" size="xs" variant="ghost" :disabled="!canGoBack || loading" @click="movePage(-1)" />
            </UTooltip>
            <UTooltip text="Next page">
              <UButton aria-label="Next page" icon="i-lucide-chevron-right" size="xs" variant="ghost" :disabled="!canGoForward || loading" @click="movePage(1)" />
            </UTooltip>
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
    </UDashboardPanel>
    <USlideover
      v-model:open="rowOpen"
      :title="rowTitle"
      :description="selectedTable ? `${selectedTable.name} · ${database?.database}` : undefined"
      :ui="{ content: 'sm:max-w-xl' }"
    >
      <template #body>
        <dl class="divide-y divide-default border-b border-default">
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
              <UTooltip v-if="!field.null" text="Copy">
                <CopyButton
                  class="-my-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                  :value="field.text"
                  :aria-label="`Copy ${field.column.name}`"
                  size="xs"
                />
              </UTooltip>
            </dd>
          </div>
        </dl>
      </template>
    </USlideover>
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

@media (max-width: 639px) {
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
