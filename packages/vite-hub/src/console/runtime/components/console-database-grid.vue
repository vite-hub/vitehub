<script setup lang="ts">
import type { ColumnDef, RowSelectionState, SortingState, Updater } from "@tanstack/vue-table";
import { getCoreRowModel, useVueTable } from "@tanstack/vue-table";
import { computed } from "vue";

import type { ConsoleDatabaseColumn } from "./console-database-model";
import Icon from "./console-icon.vue";

type GridRow = Record<string, string | null>;

const props = defineProps<{
  columns: readonly Pick<ConsoleDatabaseColumn, "key" | "name">[];
  direction: "asc" | "desc";
  emptyText: string;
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
  props.columns.map((column) => ({ id: column.key, accessorKey: column.key, header: column.name })),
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
  <div class="database-grid relative min-h-0 flex-1 overflow-auto" data-slot="database-grid">
    <table class="w-max min-w-full border-separate border-spacing-0 font-mono" :aria-busy="loading ? 'true' : undefined">
      <thead class="database-grid__head sticky top-0 z-1 bg-default" :class="{ 'is-loading': loading }">
        <tr v-for="headerGroup in table.getHeaderGroups()" :key="headerGroup.id">
          <th
            v-for="header in headerGroup.headers"
            :key="header.id"
            scope="col"
            :aria-sort="ariaSort(header.column.getIsSorted())"
            class="h-9 border-r border-b border-default p-0 text-start text-xs font-normal whitespace-nowrap text-muted last:border-r-0"
            :class="{ 'text-end': numericColumns.has(header.column.id) }"
          >
            <button
              type="button"
              class="database-grid__sort flex h-9 w-full items-center gap-1 px-2.5 py-2 hover:text-highlighted"
              :class="{ 'flex-row-reverse': numericColumns.has(header.column.id) }"
              @click="header.column.toggleSorting(undefined, false)"
            >
              <span>{{ header.column.columnDef.header }}</span>
              <Icon v-if="header.column.getIsSorted()" :name="header.column.getIsSorted() === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'" class="size-3 shrink-0" aria-hidden="true" />
            </button>
          </th>
        </tr>
      </thead>
      <tbody>
        <template v-if="table.getRowModel().rows.length">
          <tr
            v-for="row in table.getRowModel().rows"
            :key="row.id"
            tabindex="0"
            :aria-selected="row.getIsSelected()"
            class="database-grid__row cursor-pointer hover:bg-elevated/50"
            @click="selectRow($event, row.index)"
            @keydown.self.exact.enter.space="selectRow($event, row.index)"
          >
            <td
              v-for="cell in row.getVisibleCells()"
              :key="cell.id"
              class="h-9 max-w-72 truncate border-r border-b border-default px-2.5 py-2 text-xs whitespace-nowrap tabular-nums text-toned last:border-r-0"
              :class="{ 'text-right': numericColumns.has(cell.column.id) }"
            >
              <!-- SQL NULL renders as a dimmed italic marker, so it does not look like the text "NULL". -->
              <span v-if="cell.getValue() === null" class="italic text-dimmed">NULL</span>
              <!-- Cells cut long values at 18rem. The title shows the whole value on hover. -->
              <span v-else :title="String(cell.getValue())">{{ cell.getValue() }}</span>
            </td>
          </tr>
        </template>
        <tr v-else-if="loading">
          <td :colspan="columns.length || 1" class="py-6" />
        </tr>
        <tr v-else>
          <td :colspan="columns.length || 1" class="h-40 py-6 text-center text-sm text-muted">{{ emptyText }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.database-grid:focus-visible,
.database-grid__row:focus-visible,
.database-grid__sort:focus-visible {
  outline: 3px solid color-mix(in oklab, var(--primary) 25%, transparent);
  outline-offset: -3px;
}

.database-grid__head th {
  border-bottom-color: var(--ui-border-accented);
}

.database-grid__row[aria-selected="true"] {
  background: color-mix(in oklab, var(--muted) 50%, transparent);
}

/* A 1px bar under the header runs while rows load. */
.database-grid__head.is-loading::after {
  animation: database-grid-loading 2s linear infinite;
  background: var(--primary);
  bottom: 0;
  content: "";
  height: 1px;
  position: absolute;
  width: 50%;
}

@keyframes database-grid-loading {
  from {
    transform: translateX(-100%);
  }

  to {
    transform: translateX(200%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .database-grid__head.is-loading::after {
    animation: none;
    width: 100%;
  }
}
</style>
