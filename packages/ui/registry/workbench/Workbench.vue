<script setup lang="ts">
import "../core/vitehub.css";
import "./workbench.css";
import { Columns2, Ellipsis, GripVertical, PanelLeft, PanelRight, PictureInPicture2, Plus, X } from "@lucide/vue";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/vue/tabs";
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, useId, useTemplateRef, watch } from "vue";
import { useWorkbenchColumns } from "./columns.ts";
import { readWorkbenchLayout, WORKBENCH_MAIN_MIN_WIDTH, WORKBENCH_MIN_WIDTH, writeWorkbenchLayout } from "./layout.ts";
import type { WorkbenchWindow } from "./layout.ts";
import type { Component } from "vue";
import type { WorkbenchEmits, WorkbenchExposed, WorkbenchLocation, WorkbenchPlace, WorkbenchProps, WorkbenchSlots } from "./types.ts";
import WorkbenchMenu from "./WorkbenchMenu.vue";

defineOptions({ name: "Workbench", inheritAttrs: false });

const {
  surfaces = [],
  home,
  storageKey,
  surface,
  defaultSurface = null,
  panelOpen: panelOpenProp = undefined,
  defaultPanelOpen = false,
  defaultWidth = 560,
  minWidth = WORKBENCH_MIN_WIDTH,
  mainMinWidth = WORKBENCH_MAIN_MIN_WIDTH,
  keepMounted,
  floatingToggle = false,
  floatable = false,
  panelLabel = "Right panel",
} = defineProps<WorkbenchProps>();

const emit = defineEmits<WorkbenchEmits>();
const slots = defineSlots<WorkbenchSlots>();

const known = (id: string | null | undefined) => surfaces.some(item => item.id === id);

const root = useTemplateRef<HTMLElement>("root");
const rootWidth = ref(0);
const rootHeight = ref(0);
const narrow = computed(() => rootWidth.value > 0 && rootWidth.value < 768);

const main = useWorkbenchColumns({ enabled: () => known(home), known, narrow: () => narrow.value });
const inMain = (id: string) => main.indexOf(id) >= 0;
const tabbed = computed(() => main.tabs.value.length > 1);
if (known(home)) main.set([{ tabs: [home!], active: home! }]);
const fallback = () => (slots.launcher || known(home) ? null : surfaces[0]?.id ?? null);

const localPanelOpen = ref(defaultPanelOpen);
const panelOpen = computed({
  get: () => panelOpenProp ?? localPanelOpen.value,
  set: (open: boolean) => {
    if (open === (panelOpenProp ?? localPanelOpen.value)) return;
    if (panelOpenProp === undefined) localPanelOpen.value = open;
    emit("update:panelOpen", open);
  },
});

const width = ref(defaultWidth);
const resizing = ref(false);
const initialTabs = (defaultSurface ? [defaultSurface] : []).filter(id => known(id) && !inMain(id));
const tabs = ref<string[]>(initialTabs);
const localActive = ref<string | null>(initialTabs[0] ?? fallback());
const active = computed({
  get: () => {
    const id = surface !== undefined ? surface : localActive.value;
    return id && known(id) && !inMain(id) ? id : fallback();
  },
  set: (id: string | null) => {
    if (id === (surface !== undefined ? surface : localActive.value)) return;
    if (surface === undefined) localActive.value = id;
    emit("update:surface", id);
  },
});
const visibleTabs = computed(() => {
  const pinned = surfaces.filter(item => item.pinned).map(item => item.id);
  const valid = [...pinned, ...tabs.value.filter(id => known(id) && !pinned.includes(id))].filter(id => !inMain(id));
  return active.value && known(active.value) && !valid.includes(active.value) ? [...valid, active.value] : valid;
});
if (active.value && known(active.value) && !tabs.value.includes(active.value)) tabs.value.push(active.value);

const uid = useId();
const windows = ref<Record<string, WorkbenchWindow>>({});
const stack = ref<string[]>([]);
const moving = ref<string | null>(null);
const docking = ref(false);
const floating = computed(() => (floatable && !narrow.value ? visibleTabs.value.filter(id => id in windows.value) : []));
const dockedTabs = computed(() => visibleTabs.value.filter(id => !floating.value.includes(id)));
const dockedActive = computed(() => (active.value && floating.value.includes(active.value) ? null : active.value));
const existingWindowBody = (id: string) => (floating.value.includes(id) ? `[data-window-body='${windowBody(id)}']` : undefined);
const windowBody = (id: string) => `${uid}-${surfaces.findIndex(item => item.id === id)}`;
const tabId = (id: string) => `${windowBody(id)}-tab`;

const hosted = computed<string[]>((before) => {
  if (!known(home)) return [];
  const now = surfaces.map(item => item.id).filter(id => inMain(id) || floating.value.includes(id) || (panelMounted.value && visibleTabs.value.includes(id)));
  return [...(before ?? []).filter(id => now.includes(id)), ...now.filter(id => !before?.includes(id))];
});
const columnsEl = useTemplateRef<HTMLElement>("columns");
const bodies = new Map<string, HTMLElement>();

function keepBody(id: string, el: unknown) {
  if (el instanceof HTMLElement) bodies.set(id, el);
  else bodies.delete(id);
}

function placeSurfaces() {
  for (const id of hosted.value) {
    const target = inMain(id) ? columnsEl.value : root.value?.querySelector(`[data-${floating.value.includes(id) ? "window" : "panel"}-body='${windowBody(id)}']`);
    const body = bodies.get(id);
    if (body && target && body.parentElement !== target) target.append(body);
  }
}
onUpdated(placeSurfaces);
const shownColumn = (id: string) => main.shown.value.findIndex(column => column.active === id);

function placed(id: string): WorkbenchWindow {
  const rect = windows.value[id]!;
  const width = Math.min(rect.width, rootWidth.value || rect.width);
  const height = Math.min(rect.height, rootHeight.value || rect.height);
  return {
    width,
    height,
    x: Math.max(0, Math.min(rect.x, (rootWidth.value || Infinity) - width)),
    y: Math.max(0, Math.min(rect.y, (rootHeight.value || Infinity) - height)),
  };
}

function raise(id: string) {
  if (stack.value.at(-1) !== id) stack.value = [...stack.value.filter(item => item !== id), id];
}

function floatWindow(id: string, at: { x?: number; y?: number }) {
  if (id in windows.value) return;
  if (!tabs.value.includes(id)) tabs.value = [...tabs.value, id];
  const windowWidth = Math.min(width.value, 420);
  const height = Math.min(560, Math.max(240, rootHeight.value - 32));
  const offset = floating.value.length * 24;
  const others = dockedTabs.value.filter(tab => tab !== id);
  windows.value = {
    ...windows.value,
    [id]: {
      width: windowWidth,
      height,
      x: at.x ?? Math.max(16, rootWidth.value - windowWidth - 16 - offset),
      y: at.y ?? 16 + offset,
    },
  };
  raise(id);
  if (active.value === id && others.length) active.value = others[0]!;
  else if (!others.length) panelOpen.value = false;
}

function dropWindow(id: string) {
  if (!(id in windows.value)) return;
  const { [id]: _, ...rest } = windows.value;
  windows.value = rest;
  stack.value = stack.value.filter(item => item !== id);
}

function leavePanel(id: string) {
  const index = dockedTabs.value.indexOf(id);
  const others = dockedTabs.value.filter(tab => tab !== id);
  tabs.value = tabs.value.filter(tab => tab !== id);
  dropWindow(id);
  if (active.value === id) active.value = others[Math.max(0, index - 1)] ?? null;
}

const homePlace = (id: string): WorkbenchPlace => (known(home) && (id === home || surfaceById.value.get(id)?.mainOnly) ? { kind: "column", column: id === home ? 0 : undefined } : { kind: "panel" });

function allowed(id: string, place: WorkbenchPlace) {
  const item = surfaceById.value.get(id);
  if (!item) return false;
  if (place.kind === "column" || place.kind === "split") return known(home) && !item.pinned;
  if (item.mainOnly || (place.kind === "window" && (!floatable || narrow.value))) return false;
  return !(id === home && inMain(id) && main.tabs.value.length === 1);
}

function settle() {
  main.set(main.columns.value);
  if (!known(home) || main.tabs.value.length) return;
  leavePanel(home!);
  main.add(home!, { kind: "split" });
}

function putSurface(id: string, place: WorkbenchPlace) {
  if (!allowed(id, place)) return false;
  if (place.kind === "column" || place.kind === "split") {
    leavePanel(id);
    main.add(id, place);
  }
  else {
    main.remove(id);
    if (place.kind === "window") floatWindow(id, place);
    else {
      dropWindow(id);
      if (!tabs.value.includes(id)) tabs.value = [...tabs.value, id];
      active.value = id;
      panelOpen.value = true;
    }
  }
  settle();
  return true;
}

function locateSurface(id: string): WorkbenchLocation {
  const column = main.indexOf(id);
  if (column >= 0) return { kind: "column", column: narrow.value ? 0 : column };
  if (floating.value.includes(id)) return { kind: "window" };
  return visibleTabs.value.includes(id) ? { kind: "panel" } : null;
}

function floatSurface(id: string, at: { x?: number; y?: number } = {}) {
  putSurface(id, { kind: "window", ...at });
}

function dockSurface(id: string) {
  if (id in windows.value) putSurface(id, homePlace(id));
}

watch(active, (id) => {
  if (id && floating.value.includes(id)) raise(id);
});

function trackPointer(event: PointerEvent, move: (dx: number, dy: number, next: PointerEvent) => void, done: (next: PointerEvent) => void) {
  const stop = (next: PointerEvent) => {
    window.removeEventListener("pointermove", step);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
    done(next);
  };
  const step = (next: PointerEvent) => move(next.clientX - event.clientX, next.clientY - event.clientY, next);
  window.addEventListener("pointermove", step);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

const nearDock = (event: PointerEvent) => !!root.value && event.clientX > root.value.getBoundingClientRect().right - 24;

function moveWindow(event: PointerEvent, id: string, origin = placed(id)) {
  moving.value = id;
  raise(id);
  trackPointer(event, (dx, dy, next) => {
    windows.value = { ...windows.value, [id]: { ...origin, x: origin.x + dx, y: origin.y + dy } };
    docking.value = nearDock(next);
  }, (next) => {
    moving.value = null;
    docking.value = false;
    if (nearDock(next)) dockSurface(id);
    else windows.value = { ...windows.value, [id]: placed(id) };
  });
}

function startWindowMove(event: PointerEvent, id: string) {
  if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button:not([data-slot='workbench-window-grip'])"))) return;
  event.preventDefault();
  moveWindow(event, id);
}

function moveWindowWithKeys(event: KeyboardEvent, id: string) {
  const step = event.shiftKey ? 64 : 16;
  const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
  if (!delta) return;
  event.preventDefault();
  const rect = placed(id);
  windows.value = { ...windows.value, [id]: { ...rect, x: rect.x + delta[0]!, y: rect.y + delta[1]! } };
  windows.value = { ...windows.value, [id]: placed(id) };
}

function startTabDrag(event: PointerEvent, id: string) {
  if (!floatable || narrow.value || event.button !== 0 || !root.value) return;
  const box = root.value.getBoundingClientRect();
  let pulled = false;
  trackPointer(event, (dx, dy, next) => {
    if (pulled || Math.hypot(dx, dy) < 24) return;
    pulled = true;
    const windowWidth = Math.min(width.value, 420);
    floatSurface(id, { x: next.clientX - box.left - windowWidth / 2, y: next.clientY - box.top - 16 });
    moveWindow(next, id, windows.value[id]);
  }, () => {});
}

function keepWindowSize(event: PointerEvent, id: string) {
  const el = event.currentTarget;
  if (!(el instanceof HTMLElement) || moving.value) return;
  const rect = windows.value[id]!;
  if (el.offsetWidth !== rect.width || el.offsetHeight !== rect.height)
    windows.value = { ...windows.value, [id]: { ...placed(id), width: el.offsetWidth, height: el.offsetHeight } };
  el.style.width = "";
  el.style.height = "";
}

watch([panelOpen, width, tabs, active, windows, main.columns], () => {
  writeWorkbenchLayout(storageKey, {
    columns: known(home) ? main.columns.value : undefined,
    panelOpen: panelOpen.value,
    width: width.value,
    tabs: visibleTabs.value,
    active: active.value,
    windows: windows.value,
  });
}, { deep: true });

watch([() => surface, () => surfaces], ([id]) => {
  if (id === undefined || (id !== null && !known(id))) return;
  if (id && inMain(id)) main.activate(id);
  else if (id && !tabs.value.includes(id)) tabs.value = [...tabs.value, id];
}, { immediate: true });
watch([() => home, () => surfaces], settle);

let observer: ResizeObserver | undefined;
let frame = 0;
onMounted(() => {
  const saved = readWorkbenchLayout(storageKey);
  const stored = known(home) && !saved.columns ? {} : saved;
  if (known(home) && stored.columns) main.set(stored.columns);
  localPanelOpen.value = stored.panelOpen ?? localPanelOpen.value;
  width.value = stored.width ?? width.value;
  if (stored.tabs) {
    const kept = stored.tabs.filter(id => known(id) && !inMain(id));
    if (kept.length || !stored.tabs.length) tabs.value = kept;
  }
  if (known(stored.active)) localActive.value = stored.active ?? null;
  else if (stored.tabs) localActive.value = tabs.value[0] ?? null;
  if (active.value && known(active.value) && !tabs.value.includes(active.value)) tabs.value = [...tabs.value, active.value];
  if (floatable && stored.windows) windows.value = stored.windows;
  settle();
  placeSurfaces();
  const measure = () => {
    rootWidth.value = root.value?.clientWidth ?? 0;
    rootHeight.value = root.value?.clientHeight ?? 0;
  };
  let measured = false;
  observer = new ResizeObserver(() => {
    if (!measured) {
      measured = true;
      measure();
      return;
    }
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  });
  if (root.value) observer.observe(root.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  cancelAnimationFrame(frame);
});

const lastPlace = new Map<string, WorkbenchPlace>();

function openSurface(id: string) {
  if (!known(id)) return;
  if (inMain(id)) main.activate(id);
  else if (visibleTabs.value.includes(id)) {
    active.value = id;
    panelOpen.value = true;
  }
  else putSurface(id, lastPlace.get(id) ?? homePlace(id));
}

function closeSurface(id: string) {
  const column = main.indexOf(id);
  if (column >= 0) {
    if (id === home && main.tabs.value.length === 1) return;
    lastPlace.set(id, main.columns.value[column]!.tabs.length > 1 ? { kind: "column", column } : { kind: "split", column: Math.max(0, column - 1), before: column === 0 });
    main.remove(id);
    settle();
    return;
  }
  if (surfaceById.value.get(id)?.pinned || (!slots.launcher && !known(home) && visibleTabs.value.length === 1)) return;
  lastPlace.delete(id);
  const index = visibleTabs.value.indexOf(id);
  tabs.value = visibleTabs.value.filter(tab => tab !== id);
  if (active.value === id) active.value = tabs.value[Math.max(0, index - 1)] ?? null;
}

function togglePanel() {
  if (!panelOpen.value && active.value && floating.value.includes(active.value) && dockedTabs.value.length)
    active.value = dockedTabs.value[0]!;
  panelOpen.value = !panelOpen.value;
}

defineExpose<WorkbenchExposed>({ openSurface, closeSurface, putSurface, locateSurface, togglePanel, floatSurface, dockSurface });

function startResize(event: PointerEvent) {
  if (event.button !== 0) return;
  const handle = event.currentTarget;
  if (!(handle instanceof HTMLElement)) return;
  const startX = event.clientX;
  const startWidth = width.value;
  resizing.value = true;
  handle.setPointerCapture(event.pointerId);
  const move = (next: PointerEvent) => {
    const max = Math.max(minWidth, (rootWidth.value || window.innerWidth) - mainMinWidth);
    width.value = Math.round(Math.min(max, Math.max(minWidth, startWidth + startX - next.clientX)));
  };
  const stop = () => {
    resizing.value = false;
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", stop);
    handle.removeEventListener("pointercancel", stop);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", stop);
  handle.addEventListener("pointercancel", stop);
}

function resizeWithKeys(event: KeyboardEvent) {
  const step = event.shiftKey ? 64 : 16;
  const max = Math.max(minWidth, (rootWidth.value || window.innerWidth) - mainMinWidth);
  if (event.key === "ArrowLeft") width.value = Math.min(max, width.value + step);
  else if (event.key === "ArrowRight") width.value = Math.max(minWidth, width.value - step);
  else return;
  event.preventDefault();
}

const open = computed(() => panelOpen.value && surfaces.length > 0 && (floating.value.length === 0 || dockedActive.value !== null || ((!!slots.launcher || known(home)) && !active.value)));
const panelMounted = computed(() => open.value || ((!!keepMounted || floating.value.length > 0) && surfaces.length > 0));
const available = computed(() => surfaces.filter(item => !visibleTabs.value.includes(item.id) && allowed(item.id, { kind: "panel" })));
const columnAvailable = (tabs: string[]) => surfaces.filter(item => !tabs.includes(item.id) && allowed(item.id, { kind: "column" }));
const surfaceById = computed(() => new Map(surfaces.map(item => [item.id, item])));
const closable = (id: string) => (inMain(id) ? id !== home || tabbed.value : (known(home) || visibleTabs.value.length > 1) && !surfaceById.value.get(id)?.pinned);
const toggleTitle = computed(() => (panelOpen.value ? `Close ${panelLabel.toLowerCase()}` : `Open ${panelLabel.toLowerCase()}`));

function selectTab(id: string | null) {
  active.value = id;
}

function closeWithMiddleClick(event: MouseEvent, id: string) {
  if (closable(id) && event.button === 1) closeSurface(id);
}

async function focusTab(id: string | null) {
  await nextTick();
  const tab = [...root.value?.querySelectorAll<HTMLElement>("[data-tab]") ?? []].find(item => item.dataset.tab === id);
  (tab ?? columnsEl.value)?.focus();
}

function closeColumnTab(id: string) {
  const column = main.columns.value[main.indexOf(id)];
  closeSurface(id);
  void focusTab(column?.active ?? main.focused.value);
}

function moves(id: string) {
  const column = main.columns.value[main.indexOf(id)];
  const places: { id: WorkbenchPlace["kind"]; label: string; icon: Component; show: boolean }[] = [
    { id: "column", label: "Move to main", icon: PanelLeft, show: !column },
    { id: "split", label: "Move to new column", icon: Columns2, show: !narrow.value && column?.tabs.length !== 1 },
    { id: "panel", label: "Move to panel", icon: PanelRight, show: !!column },
    { id: "window", label: "Open in a window", icon: PictureInPicture2, show: !!column },
  ];
  return places.filter(place => place.show && allowed(id, { kind: place.id }));
}

function move(id: string, kind: string) {
  const place = moves(id).find(item => item.id === kind);
  if (!place) return;
  putSurface(id, { kind: place.id });
  void focusTab(id);
}
</script>

<template>
  <div
    ref="root"
    v-bind="$attrs"
    data-slot="workbench"
    :data-panel-open="open ? '' : undefined"
    :data-resizing="resizing ? '' : undefined"
    :data-moving="moving ? '' : undefined"
    :data-docking="docking ? '' : undefined"
    :style="{
      '--vh-workbench-panel-width': `${width}px`,
      '--vh-workbench-panel-min': `${minWidth}px`,
      '--vh-workbench-main-min': `${mainMinWidth}px`,
    }"
  >
    <div data-slot="workbench-main">
      <div
        v-if="hosted.length"
        ref="columns"
        data-slot="workbench-columns"
        tabindex="-1"
        :data-tabbed="tabbed ? '' : undefined"
        :style="{ '--vh-workbench-column-count': main.shown.value.length }"
      >
        <template v-if="tabbed">
          <Tabs v-for="(column, index) in main.shown.value" :key="column.tabs[0]" :value="column.active" @update:value="$event && main.activate($event)">
            <template #render="{ props: part, children }">
              <div v-bind="part" data-slot="workbench-column-header" :data-column="index" :style="{ '--vh-workbench-column': index + 1 }">
                <component :is="children" />
              </div>
            </template>
            <TabsList :aria-label="`Tabs in column ${index + 1}`">
              <template #render="{ props: part, children }">
                <div v-bind="part" data-slot="workbench-tabs"><component :is="children" /></div>
              </template>
              <div
                v-for="id in column.tabs"
                :key="id"
                data-slot="workbench-tab"
                :data-active="id === column.active ? '' : undefined"
                :data-closable="closable(id) ? '' : undefined"
              >
                <TabsTab :value="id">
                  <template #render="{ props: part, children }">
                    <button v-bind="part" :id="tabId(id)" data-slot="workbench-tab-button" :data-tab="id" @auxclick="$event.button === 1 && closable(id) && closeColumnTab(id)">
                      <component :is="children" />
                    </button>
                  </template>
                  <component :is="surfaceById.get(id)!.icon" data-slot="workbench-tab-icon" aria-hidden="true" />
                  <span>{{ surfaceById.get(id)!.label }}</span>
                </TabsTab>
                <button
                  v-if="closable(id)"
                  type="button"
                  data-slot="workbench-tab-close"
                  :aria-label="`Close ${surfaceById.get(id)!.label}`"
                  @click="closeColumnTab(id)"
                >
                  <X aria-hidden="true" />
                </button>
              </div>
            </TabsList>
            <WorkbenchMenu
              v-if="columnAvailable(column.tabs).length"
              data-slot="workbench-new-tab"
              data-motion="none"
              :label="`Open in column ${index + 1}`"
              :items="columnAvailable(column.tabs)"
              @select="putSurface($event, { kind: 'column', column: narrow ? undefined : index })"
            >
              <Plus aria-hidden="true" />
            </WorkbenchMenu>
            <div v-if="column.active && moves(column.active).length" data-slot="workbench-controls">
              <WorkbenchMenu
                data-slot="workbench-tab-menu"
                data-motion="none"
                :label="`Move ${surfaceById.get(column.active)!.label}`"
                :items="moves(column.active)"
                @select="move(column.active, $event)"
              >
                <Ellipsis aria-hidden="true" />
              </WorkbenchMenu>
            </div>
          </Tabs>
        </template>
        <div
          v-for="id in hosted"
          :key="id"
          :ref="el => keepBody(id, el)"
          data-slot="workbench-surface"
          :role="inMain(id) && tabbed ? 'tabpanel' : undefined"
          :aria-labelledby="inMain(id) && tabbed ? tabId(id) : undefined"
          :data-column="shownColumn(id) < 0 ? undefined : shownColumn(id)"
          :hidden="inMain(id) && shownColumn(id) < 0"
          :style="{ '--vh-workbench-column': shownColumn(id) < 0 ? undefined : shownColumn(id) + 1 }"
        >
          <slot :name="`surface-${id}`" :surface="surfaceById.get(id)!">
            <slot name="surface" :surface="surfaceById.get(id)!" />
          </slot>
        </div>
      </div>
      <slot />
      <button
        v-if="floatingToggle && !open && surfaces.length"
        type="button"
        data-slot="workbench-panel-toggle"
        class="workbench-floating-toggle"
        :aria-label="toggleTitle"
        :title="toggleTitle"
        aria-pressed="false"
        @click="togglePanel"
      >
        <PanelRight aria-hidden="true" />
      </button>
    </div>

    <section
      v-for="id in floating"
      :key="id"
      data-slot="workbench-window"
      :aria-label="surfaceById.get(id)!.label"
      :style="{
        '--vh-workbench-window-x': `${placed(id).x}px`,
        '--vh-workbench-window-y': `${placed(id).y}px`,
        '--vh-workbench-window-width': `${placed(id).width}px`,
        '--vh-workbench-window-height': `${placed(id).height}px`,
        '--vh-workbench-window-z': 50 + stack.indexOf(id),
      }"
      @pointerdown.capture="raise(id)"
      @pointerup="keepWindowSize($event, id)"
    >
      <header data-slot="workbench-window-bar" @pointerdown="startWindowMove($event, id)">
        <button
          type="button"
          data-slot="workbench-window-grip"
          :aria-label="`Move ${surfaceById.get(id)!.label}`"
          title="Drag to move, or use the arrow keys"
          @keydown="moveWindowWithKeys($event, id)"
        >
          <GripVertical aria-hidden="true" />
        </button>
        <component :is="surfaceById.get(id)!.icon" data-slot="workbench-tab-icon" aria-hidden="true" />
        <span>{{ surfaceById.get(id)!.label }}</span>
        <button
          type="button"
          data-slot="workbench-panel-toggle"
          :aria-label="`Dock ${surfaceById.get(id)!.label}`"
          :title="`Dock ${surfaceById.get(id)!.label}`"
          @click="dockSurface(id)"
        >
          <PanelRight aria-hidden="true" />
        </button>
      </header>
      <div data-slot="workbench-window-body" :data-window-body="windowBody(id)" />
    </section>

    <div
      v-if="open"
      data-slot="workbench-resizer"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      :aria-label="`Resize ${panelLabel.toLowerCase()}`"
      :aria-valuenow="width"
      :aria-valuemin="minWidth"
      @pointerdown="startResize"
      @keydown="resizeWithKeys"
      @dblclick="width = defaultWidth"
    />

    <Tabs v-if="panelMounted" :value="dockedActive" @update:value="selectTab">
      <template #render="{ props: part, children }">
        <aside v-bind="part" :inert="!open" data-slot="workbench-panel" :aria-label="panelLabel">
          <component :is="children" />
        </aside>
      </template>

      <div data-slot="workbench-panel-header" :data-empty="hosted.length && !dockedTabs.length ? '' : undefined">
        <TabsList>
          <template #render="{ props: part, children }">
            <div v-bind="part" data-slot="workbench-tabs"><component :is="children" /></div>
          </template>
          <template v-for="id in dockedTabs" :key="id">
            <div
              v-if="surfaceById.get(id)"
              data-slot="workbench-tab"
              :data-active="id === active ? '' : undefined"
              :data-closable="closable(id) ? '' : undefined"
            >
              <TabsTab :value="id">
                <template #render="{ props: part, children }">
                  <button v-bind="part" data-slot="workbench-tab-button" :data-tab="id" @auxclick="closeWithMiddleClick($event, id)" @pointerdown="startTabDrag($event, id)">
                    <component :is="children" />
                  </button>
                </template>
                <component :is="surfaceById.get(id)!.icon" data-slot="workbench-tab-icon" aria-hidden="true" />
                <span>{{ surfaceById.get(id)!.label }}</span>
              </TabsTab>
              <button
                v-if="closable(id)"
                type="button"
                data-slot="workbench-tab-close"
                :aria-label="`Close ${surfaceById.get(id)!.label}`"
                @click="closeSurface(id)"
              >
                <X aria-hidden="true" />
              </button>
            </div>
          </template>
        </TabsList>
        <button v-if="$slots.launcher" type="button" data-slot="workbench-new-tab" aria-label="Open a surface" @click="selectTab(null)">
          <Plus aria-hidden="true" />
        </button>
        <WorkbenchMenu v-else-if="available.length" data-slot="workbench-new-tab" data-motion="none" label="Open tab" :items="available" @select="openSurface">
          <Plus aria-hidden="true" />
        </WorkbenchMenu>

        <div data-slot="workbench-controls">
          <slot name="panel-controls" />
          <WorkbenchMenu
            v-if="hosted.length && dockedActive && moves(dockedActive).length"
            data-slot="workbench-tab-menu"
            data-motion="none"
            :label="`Move ${surfaceById.get(dockedActive)!.label}`"
            :items="moves(dockedActive)"
            @select="move(dockedActive, $event)"
          >
            <Ellipsis aria-hidden="true" />
          </WorkbenchMenu>
          <button
            v-if="floatable && !narrow && dockedActive"
            type="button"
            data-slot="workbench-panel-toggle"
            data-action="float"
            :aria-label="`Open ${surfaceById.get(dockedActive)!.label} in a window`"
            :title="`Open ${surfaceById.get(dockedActive)!.label} in a window`"
            @click="floatSurface(dockedActive)"
          >
            <PictureInPicture2 aria-hidden="true" />
          </button>
          <button
            type="button"
            data-slot="workbench-panel-toggle"
            :aria-label="toggleTitle"
            :title="toggleTitle"
            :aria-pressed="panelOpen ? 'true' : 'false'"
            @click="togglePanel"
          >
            <PanelRight aria-hidden="true" />
          </button>
        </div>
      </div>

      <TabsPanel v-for="id in visibleTabs" :key="id" :value="id" keep-mounted>
        <template #render="{ props: part, children }">
          <div v-bind="part" data-slot="workbench-panel-body" :data-panel-body="windowBody(id)">
            <component :is="children" />
            <div v-if="resizing" data-slot="workbench-resize-shield" />
          </div>
        </template>
        <Teleport v-if="!hosted.length" :to="existingWindowBody(id)" :disabled="!floating.includes(id)">
          <slot :name="`surface-${id}`" :surface="surfaceById.get(id)!">
            <slot name="surface" :surface="surfaceById.get(id)!" />
          </slot>
        </Teleport>
      </TabsPanel>
      <div v-if="!active && $slots.launcher" data-slot="workbench-panel-body"><slot name="launcher" /></div>
    </Tabs>
  </div>
</template>
