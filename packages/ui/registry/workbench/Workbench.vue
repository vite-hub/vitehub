<script setup lang="ts">
import "../core/vitehub.css";
import "./workbench.css";
import { GripVertical, PanelRight, PictureInPicture2, Plus, X } from "@lucide/vue";
import { MenuTrigger } from "@ui-sdk/vue/menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut } from "../dropdown-menu/index.ts";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/vue/tabs";
import { computed, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch } from "vue";
import { readWorkbenchLayout, WORKBENCH_MAIN_MIN_WIDTH, WORKBENCH_MIN_WIDTH, writeWorkbenchLayout } from "./layout.ts";
import type { WorkbenchWindow } from "./layout.ts";
import type { WorkbenchEmits, WorkbenchExposed, WorkbenchProps, WorkbenchSlots } from "./types.ts";

defineOptions({ name: "Workbench", inheritAttrs: false });

const {
  surfaces = [],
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
const initialTabs = (defaultSurface ? [defaultSurface] : []).filter(known);
const tabs = ref<string[]>(initialTabs);
const localActive = ref<string | null>(initialTabs[0] ?? (slots.launcher ? null : surfaces[0]?.id ?? null));
const active = computed({
  get: () => {
    const id = surface !== undefined ? surface : localActive.value;
    if (known(id)) return id;
    return slots.launcher ? null : surfaces[0]?.id ?? null;
  },
  set: (id: string | null) => {
    if (id === (surface !== undefined ? surface : localActive.value)) return;
    if (surface === undefined) localActive.value = id;
    emit("update:surface", id);
  },
});
const visibleTabs = computed(() => {
  const pinned = surfaces.filter(item => item.pinned).map(item => item.id);
  const valid = [...pinned, ...tabs.value.filter(id => known(id) && !pinned.includes(id))];
  return active.value && known(active.value) && !valid.includes(active.value) ? [...valid, active.value] : valid;
});
if (active.value && known(active.value) && !tabs.value.includes(active.value)) tabs.value.push(active.value);

const root = useTemplateRef<HTMLElement>("root");
const rootWidth = ref(0);
const rootHeight = ref(0);

const uid = useId();
const windows = ref<Record<string, WorkbenchWindow>>({});
const stack = ref<string[]>([]);
const moving = ref<string | null>(null);
const docking = ref(false);
const narrow = computed(() => rootWidth.value > 0 && rootWidth.value < 768);
const floating = computed(() => (floatable && !narrow.value ? visibleTabs.value.filter(id => id in windows.value) : []));
const dockedTabs = computed(() => visibleTabs.value.filter(id => !floating.value.includes(id)));
const dockedActive = computed(() => (active.value && floating.value.includes(active.value) ? null : active.value));
const existingWindowBody = (id: string) => (floating.value.includes(id) ? `[data-window-body='${windowBody(id)}']` : undefined);
const windowBody = (id: string) => `${uid}-${surfaces.findIndex(item => item.id === id)}`;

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

function floatSurface(id: string, at?: { x: number; y: number }) {
  if (!floatable || narrow.value || !known(id) || id in windows.value) return;
  const windowWidth = Math.min(width.value, 420);
  const height = Math.min(560, Math.max(240, rootHeight.value - 32));
  const offset = floating.value.length * 24;
  const others = dockedTabs.value.filter(tab => tab !== id);
  windows.value = {
    ...windows.value,
    [id]: {
      width: windowWidth,
      height,
      x: at?.x ?? Math.max(16, rootWidth.value - windowWidth - 16 - offset),
      y: at?.y ?? 16 + offset,
    },
  };
  raise(id);
  if (active.value === id && others.length) active.value = others[0]!;
  else if (!others.length) panelOpen.value = false;
}

function dockSurface(id: string) {
  if (!(id in windows.value)) return;
  const { [id]: _, ...rest } = windows.value;
  windows.value = rest;
  stack.value = stack.value.filter(item => item !== id);
  active.value = id;
  panelOpen.value = true;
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

watch([panelOpen, width, tabs, active, windows], () => {
  writeWorkbenchLayout(storageKey, {
    panelOpen: panelOpen.value,
    width: width.value,
    tabs: visibleTabs.value,
    active: active.value,
    windows: windows.value,
  });
}, { deep: true });

watch([() => surface, () => surfaces], ([id]) => {
  if (id === undefined || (id !== null && !known(id))) return;
  if (id && !tabs.value.includes(id)) tabs.value = [...tabs.value, id];
}, { immediate: true });

let observer: ResizeObserver | undefined;
let frame = 0;
onMounted(() => {
  const stored = readWorkbenchLayout(storageKey);
  localPanelOpen.value = stored.panelOpen ?? localPanelOpen.value;
  width.value = stored.width ?? width.value;
  if (stored.tabs) {
    const kept = stored.tabs.filter(known);
    if (kept.length || !stored.tabs.length) tabs.value = kept;
  }
  if (known(stored.active)) localActive.value = stored.active ?? null;
  else if (stored.tabs) localActive.value = tabs.value[0] ?? null;
  if (active.value && known(active.value) && !tabs.value.includes(active.value)) tabs.value = [...tabs.value, active.value];
  if (floatable && stored.windows) windows.value = stored.windows;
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

function openSurface(id: string) {
  if (!known(id)) return;
  if (!tabs.value.includes(id)) tabs.value = [...tabs.value, id];
  active.value = id;
  panelOpen.value = true;
}

function closeSurface(id: string) {
  if (surfaceById.value.get(id)?.pinned || (!slots.launcher && visibleTabs.value.length === 1)) return;
  const index = visibleTabs.value.indexOf(id);
  tabs.value = visibleTabs.value.filter(tab => tab !== id);
  if (active.value === id) active.value = tabs.value[Math.max(0, index - 1)] ?? null;
}

function togglePanel() {
  if (!panelOpen.value && active.value && floating.value.includes(active.value) && dockedTabs.value.length)
    active.value = dockedTabs.value[0]!;
  panelOpen.value = !panelOpen.value;
}

defineExpose<WorkbenchExposed>({ openSurface, closeSurface, togglePanel, floatSurface, dockSurface });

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

const menuOpen = ref(false);
function launcherKeys(event: KeyboardEvent) {
  const match = available.value.find(item => item.shortcut?.toLowerCase() === event.key.toLowerCase());
  if (!match) return;
  event.preventDefault();
  menuOpen.value = false;
  openSurface(match.id);
}

const open = computed(() => panelOpen.value && surfaces.length > 0 && (floating.value.length === 0 || dockedActive.value !== null || (!!slots.launcher && !active.value)));
const available = computed(() => surfaces.filter(item => !visibleTabs.value.includes(item.id)));
const surfaceById = computed(() => new Map(surfaces.map(item => [item.id, item])));
const closable = (id: string) => visibleTabs.value.length > 1 && !surfaceById.value.get(id)?.pinned;
const toggleTitle = computed(() => (panelOpen.value ? `Close ${panelLabel.toLowerCase()}` : `Open ${panelLabel.toLowerCase()}`));

function selectTab(id: string | null) {
  active.value = id;
}

function closeWithMiddleClick(event: MouseEvent, id: string) {
  if (closable(id) && event.button === 1) closeSurface(id);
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

    <Tabs v-if="open || ((keepMounted || floating.length) && surfaces.length)" :value="dockedActive" @update:value="selectTab">
      <template #render="{ props: part, children }">
        <aside v-bind="part" :inert="!open" data-slot="workbench-panel" :aria-label="panelLabel">
          <component :is="children" />
        </aside>
      </template>

      <div data-slot="workbench-panel-header">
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
                  <button v-bind="part" data-slot="workbench-tab-button" @auxclick="closeWithMiddleClick($event, id)" @pointerdown="startTabDrag($event, id)">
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
        <DropdownMenu v-else-if="available.length" v-model:open="menuOpen">
          <MenuTrigger>
            <template #render="{ props: part, children }">
              <button v-bind="part" data-slot="workbench-new-tab" data-motion="none" aria-label="Open tab" title="Open tab">
                <component :is="children" />
              </button>
            </template>
            <Plus aria-hidden="true" />
          </MenuTrigger>
          <DropdownMenuContent @keydown.capture="launcherKeys">
            <DropdownMenuItem v-for="item in available" :key="item.id" :value="item.id" @select="openSurface(item.id)">
              <component :is="item.icon" aria-hidden="true" />
              {{ item.label }}
              <DropdownMenuShortcut v-if="item.shortcut">{{ item.shortcut.toUpperCase() }}</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div data-slot="workbench-controls">
          <slot name="panel-controls" />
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
          <div v-bind="part" data-slot="workbench-panel-body">
            <component :is="children" />
            <div v-if="resizing" data-slot="workbench-resize-shield" />
          </div>
        </template>
        <Teleport :to="existingWindowBody(id)" :disabled="!floating.includes(id)">
          <slot :name="`surface-${id}`" :surface="surfaceById.get(id)!">
            <slot name="surface" :surface="surfaceById.get(id)!" />
          </slot>
        </Teleport>
      </TabsPanel>
      <div v-if="!active && $slots.launcher" data-slot="workbench-panel-body"><slot name="launcher" /></div>
    </Tabs>
  </div>
</template>
