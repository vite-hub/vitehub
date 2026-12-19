import { computed, ref } from "vue";
import type { WorkbenchColumn } from "./layout.ts";
import type { WorkbenchPlace } from "./types.ts";

type MainPlace = Extract<WorkbenchPlace, { kind: "column" | "split" }>;

export function useWorkbenchColumns(options: { enabled: () => boolean; known: (id: string) => boolean; narrow: () => boolean }) {
  const columns = ref<WorkbenchColumn[]>([]);
  const focused = ref<string | null>(null);
  const tabs = computed(() => columns.value.flatMap(column => column.tabs));
  const shown = computed<WorkbenchColumn[]>(() => {
    if (!options.narrow() || columns.value.length < 2) return columns.value;
    return [{ tabs: tabs.value, active: focused.value && tabs.value.includes(focused.value) ? focused.value : tabs.value[0] ?? null }];
  });

  const indexOf = (id: string) => columns.value.findIndex(column => column.tabs.includes(id));

  function set(next: WorkbenchColumn[]) {
    const seen = new Set<string>();
    columns.value = (options.enabled() ? next : []).map((column) => {
      const kept = column.tabs.filter(id => options.known(id) && !seen.has(id) && !!seen.add(id));
      return { tabs: kept, active: column.active && kept.includes(column.active) ? column.active : kept[0] ?? null };
    }).filter(column => column.tabs.length);
    if (!focused.value || !seen.has(focused.value)) focused.value = columns.value[0]?.active ?? null;
  }

  function activate(id: string) {
    const column = columns.value[indexOf(id)];
    if (!column) return;
    column.active = id;
    focused.value = id;
  }

  function remove(id: string) {
    const at = indexOf(id);
    const column = columns.value[at];
    if (!column) return;
    const index = column.tabs.indexOf(id);
    column.tabs.splice(index, 1);
    if (column.active === id) column.active = column.tabs[Math.max(0, index - 1)] ?? null;
    if (!column.tabs.length) columns.value.splice(at, 1);
    if (focused.value === id) focused.value = column.active ?? columns.value[Math.max(0, at - 1)]?.active ?? null;
  }

  function add(id: string, place: MainPlace) {
    const at = place.column ?? (place.kind === "split" ? columns.value.length - 1 : Math.max(0, focused.value ? indexOf(focused.value) : 0));
    const anchor = columns.value[at];
    if (place.kind === "column" && place.index === undefined && anchor?.tabs.includes(id)) return activate(id);
    remove(id);
    const index = anchor ? columns.value.indexOf(anchor) : -1;
    if (place.kind === "column" && index >= 0) anchor!.tabs.splice(place.index ?? anchor!.tabs.length, 0, id);
    else {
      const slot = index < 0 ? Math.max(0, Math.min(at, columns.value.length)) : place.kind === "split" && place.before ? index : index + 1;
      columns.value.splice(slot, 0, { tabs: [id], active: id });
    }
    activate(id);
  }

  return { columns, focused, tabs, shown, indexOf, set, activate, remove, add };
}
