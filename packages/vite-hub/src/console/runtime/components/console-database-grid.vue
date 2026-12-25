<script setup lang="ts">
import type { ColumnDef, RowSelectionState, SortingState, Updater } from "@tanstack/vue-table";
import { getCoreRowModel, useVueTable } from "@tanstack/vue-table";
import { useEventListener, useResizeObserver } from "@vueuse/core";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";

import type { ConsoleDatabaseColumn } from "./console-database-model";
import Icon from "./console-icon.vue";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";

type GridRow = Record<string, string | null>;

const props = defineProps<{
  cellMenu: (row: number, column?: string) => ConsoleMenuItem[];
  columns: readonly Pick<ConsoleDatabaseColumn, "foreignKey" | "key" | "name" | "primary" | "type">[];
  direction: "asc" | "desc";
  emptyText: string;
  omitEmptyText?: boolean;
  loading: boolean;
  numericColumns: ReadonlySet<string>;
  rows: GridRow[];
  selected?: number;
  sort: string;
}>();

const emit = defineEmits<{
  select: [index: number];
  sort: [column: string, direction: "asc" | "desc"];
}>();

const columnDefs = computed<ColumnDef<GridRow>[]>(() =>
  props.columns.map((column) => ({
    id: column.key,
    accessorFn: (row: GridRow) => (Object.hasOwn(row, column.key) ? row[column.key] : undefined),
    header: column.name,
  })),
);
const sorting = computed<SortingState>(() => (props.sort ? [{ id: props.sort, desc: props.direction === "desc" }] : []));
const rowSelection = computed<RowSelectionState>(() => (props.selected === undefined ? {} : { [props.selected]: true }));

const table = useVueTable<GridRow>({
  get data() {
    return props.rows;
  },
  get columns() {
    return columnDefs.value;
  },
  state: {
    get sorting() {
      return sorting.value;
    },
    get rowSelection() {
      return rowSelection.value;
    },
  },
  autoResetPageIndex: false,
  enableMultiRowSelection: false,
  enableMultiSort: false,
  getCoreRowModel: getCoreRowModel(),
  manualSorting: true,
  onSortingChange: (updater: Updater<SortingState>) => {
    const [next] = typeof updater === "function" ? updater(sorting.value) : updater;
    emit("sort", next?.id ?? "", next?.desc ? "desc" : "asc");
  },
  sortDescFirst: false,
});

const root = useTemplateRef<HTMLElement>("root");
const moreColumns = ref(false);

function measureColumns(): void {
  const element = root.value;
  moreColumns.value = Boolean(element && element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
}

useEventListener(root, "scroll", measureColumns, { passive: true });
useResizeObserver(root, measureColumns);
watch([() => props.rows, () => props.columns], () => void nextTick(measureColumns));

const menuCell = ref<{ row: number; column?: string }>();
const menuItems = computed(() => (menuCell.value ? props.cellMenu(menuCell.value.row, menuCell.value.column) : []));

function nameCell(event: Event): boolean {
  const target = event.target instanceof Element ? event.target : null;
  const row = target?.closest("tbody > tr");
  const index = row instanceof HTMLTableRowElement ? row.sectionRowIndex : -1;
  if (index < 0 || index >= props.rows.length) {
    menuCell.value = undefined;
    return false;
  }
  menuCell.value = { row: index, column: props.columns[target?.closest("td")?.cellIndex ?? -1]?.key };
  return true;
}

useEventListener(root, "pointerdown", nameCell, { capture: true });
useEventListener(root, "contextmenu", (event) => nameCell(event) || event.stopImmediatePropagation(), { capture: true });

function references(column?: Pick<ConsoleDatabaseColumn, "foreignKey">): string | undefined {
  return column?.foreignKey && `References ${column.foreignKey.table}.${column.foreignKey.column}`;
}

function ariaSort(sorted: false | "asc" | "desc"): "ascending" | "descending" | "none" {
  return sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none";
}

function selectRow(event: KeyboardEvent | MouseEvent, index: number): void {
  if (event.target instanceof Element && event.target.closest("a, button, input, label, select, textarea")) return;
  if ("repeat" in event && event.repeat) return;
  event.preventDefault();
  emit("select", index);
}
</script>

<template>
  <!-- The grid root scrolls, so its sticky header stays in view. A scrolling ancestor would scroll the header away. -->
  <ConsoleMenu context size="sm" :items="menuItems">
    <div ref="root" class="database-grid relative min-h-0 flex-1 overflow-auto" :class="{ 'mask-r-from-[calc(100%-2rem)]': moreColumns }" data-slot="database-grid" data-focus-inset>
      <table class="w-max min-w-full border-collapse font-mono" :aria-busy="loading ? 'true' : undefined">
        <thead class="database-grid__head sticky top-0 z-1 bg-default" :class="{ 'is-loading': loading }">
          <tr v-for="headerGroup in table.getHeaderGroups()" :key="headerGroup.id" class="border-b border-default">
            <th
              v-for="(header, index) in headerGroup.headers"
              :key="header.id"
              scope="col"
              :aria-sort="ariaSort(header.column.getIsSorted())"
              :title="references(columns[index])"
              class="h-9 border-r border-default p-0 text-start text-xs font-normal whitespace-nowrap text-muted last:border-r-0"
            >
              <button
                type="button"
                data-focus-inset
                class="database-grid__sort flex w-full items-center gap-1 px-2.5 py-2 hover:text-highlighted"
                :class="{ 'flex-row-reverse': numericColumns.has(header.column.id) }"
                @click="header.column.toggleSorting(undefined, false)"
              >
                <span class="flex items-center gap-1.5">
                  <Icon v-if="columns[index]?.primary" name="i-lucide-key-round" class="size-3 shrink-0 text-dimmed" aria-hidden="true" />
                  <Icon v-else-if="columns[index]?.foreignKey" name="i-lucide-link" class="size-3 shrink-0 text-dimmed" aria-hidden="true" />
                  <span>{{ header.column.columnDef.header }}</span>
                  <span v-if="columns[index]?.primary" class="sr-only">Primary key</span>
                  <span v-if="references(columns[index])" class="sr-only">{{ references(columns[index]) }}</span>
                  <span class="text-dimmed">{{ columns[index]?.type }}</span>
                </span>
                <Icon v-if="header.column.getIsSorted()" :name="header.column.getIsSorted() === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'" class="size-3 shrink-0" aria-hidden="true" />
              </button>
            </th>
          </tr>
          <tr aria-hidden="true" class="absolute start-0 z-1 h-px w-full bg-(--ui-border-accented)" />
        </thead>
        <tbody class="isolate divide-y divide-default">
          <template v-if="table.getRowModel().rows.length">
            <tr
              v-for="row in table.getRowModel().rows"
              :key="row.id"
              tabindex="0"
              :aria-selected="row.getIsSelected()"
              class="database-grid__row group/row cursor-pointer border-b border-default hover:bg-elevated/50"
              @click="selectRow($event, row.index)"
              @keydown.self.exact.enter.space="selectRow($event, row.index)"
            >
              <td
                v-for="cell in row.getVisibleCells()"
                :key="cell.id"
                class="h-9 max-w-72 truncate border-r border-default px-2.5 py-2 text-xs whitespace-nowrap tabular-nums text-toned last:border-r-0"
                :class="{ 'text-right': numericColumns.has(cell.column.id) }"
              >
                <!-- SQL NULL renders as a dimmed italic marker, so it does not look like the text "NULL". -->
                <button
                  v-if="cell.column.getIndex() === 0"
                  type="button"
                  class="group/open inline-flex max-w-full items-center gap-1 rounded-sm text-start text-highlighted"
                  :aria-label="cell.getValue() === null ? 'View row' : `View row ${cell.getValue()}`"
                  data-focus-inset
                  data-touch-exact
                  @click.stop="emit('select', row.index)"
                >
                  <span v-if="cell.getValue() === null" class="truncate italic text-dimmed">NULL</span>
                  <span v-else class="truncate" :title="String(cell.getValue())">{{ cell.getValue() }}</span>
                  <Icon name="i-lucide-panel-right-open" class="size-3.5 shrink-0 text-dimmed opacity-0 group-hover/row:opacity-100 group-focus-visible/open:opacity-100 pointer-coarse:opacity-100" aria-hidden="true" />
                </button>
                <span v-else-if="cell.getValue() === null" class="italic text-dimmed">NULL</span>
                <span v-else :title="String(cell.getValue())">{{ cell.getValue() }}</span>
              </td>
            </tr>
          </template>
          <tr v-else-if="loading">
            <td :colspan="columns.length || 1" class="py-6" />
          </tr>
          <tr v-else>
            <td :colspan="columns.length || 1" class="h-40 py-6 text-center font-sans text-sm text-muted">
              <p :data-export-omit="omitEmptyText || undefined">{{ emptyText }}</p>
              <slot name="empty" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </ConsoleMenu>
</template>

<style scoped>
.database-grid__row[aria-selected="true"] {
  background: color-mix(in oklab, var(--muted) 50%, transparent);
}

/* A 1px bar under the header pulses while rows load. */
.database-grid__head.is-loading::after {
  animation: pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
  background: var(--primary);
  bottom: 0;
  content: "";
  height: 1px;
  inset-inline: 0;
  position: absolute;
}

@media (prefers-reduced-motion: reduce) {
  .database-grid__head.is-loading::after {
    animation: none;
  }
}
</style>
