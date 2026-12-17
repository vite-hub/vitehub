<script setup lang="ts">
import "../core/vitehub.css";
import "./workbench.css";
import { PanelRight, Plus, X } from "@lucide/vue";
import { MenuTrigger } from "@ui-sdk/vue/menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut } from "../dropdown-menu/index.ts";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/vue/tabs";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch, type PropType } from "vue";
import { readWorkbenchLayout, WORKBENCH_MAIN_MIN_WIDTH, WORKBENCH_MIN_WIDTH, writeWorkbenchLayout } from "./layout.ts";
import type { WorkbenchEmits, WorkbenchExposed, WorkbenchProps, WorkbenchSlots } from "./types.ts";

defineOptions({ name: "Workbench", inheritAttrs: false });

const {
  surfaces,
  storageKey,
  surface,
  defaultSurface,
  panelOpen: panelOpenProp,
  defaultPanelOpen,
  defaultWidth,
  minWidth,
  mainMinWidth,
  keepMounted,
  floatingToggle,
  panelLabel,
} = defineProps({
  surfaces: { type: Array as PropType<WorkbenchProps["surfaces"]>, default: () => [] },
  storageKey: String,
  surface: { type: [String, null] as PropType<WorkbenchProps["surface"]> },
  defaultSurface: { type: [String, null] as PropType<WorkbenchProps["defaultSurface"]>, default: null },
  panelOpen: { type: Boolean, default: undefined },
  defaultPanelOpen: { type: Boolean, default: false },
  defaultWidth: { type: Number, default: 560 },
  minWidth: { type: Number, default: WORKBENCH_MIN_WIDTH },
  mainMinWidth: { type: Number, default: WORKBENCH_MAIN_MIN_WIDTH },
  keepMounted: Boolean,
  floatingToggle: { type: Boolean, default: false },
  panelLabel: { type: String, default: "Right panel" },
});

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
  get: () => (surface !== undefined ? surface : localActive.value),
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

watch([panelOpen, width, tabs, active], () => {
  writeWorkbenchLayout(storageKey, {
    panelOpen: panelOpen.value,
    width: width.value,
    tabs: visibleTabs.value,
    active: active.value,
  });
}, { deep: true });

watch([() => surface, () => surfaces], ([id]) => {
  if (id === undefined || (id !== null && !known(id))) return;
  if (id && !tabs.value.includes(id)) tabs.value = [...tabs.value, id];
}, { immediate: true });

let observer: ResizeObserver | undefined;
onMounted(() => {
  const stored = readWorkbenchLayout(storageKey);
  localPanelOpen.value = stored.panelOpen ?? localPanelOpen.value;
  width.value = stored.width ?? width.value;
  if (stored.tabs) {
    const kept = stored.tabs.filter(known);
    if (kept.length) tabs.value = kept;
  }
  if (known(stored.active)) localActive.value = stored.active ?? null;
  else if (stored.tabs) localActive.value = tabs.value[0] ?? null;
  if (active.value && known(active.value) && !tabs.value.includes(active.value)) tabs.value = [...tabs.value, active.value];
  observer = new ResizeObserver(() => {
    rootWidth.value = root.value?.clientWidth ?? 0;
  });
  if (root.value) observer.observe(root.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
});

function openSurface(id: string) {
  if (!known(id)) return;
  if (!tabs.value.includes(id)) tabs.value = [...tabs.value, id];
  active.value = id;
  panelOpen.value = true;
}

function closeSurface(id: string) {
  if (!closable(id)) return;
  const index = visibleTabs.value.indexOf(id);
  tabs.value = visibleTabs.value.filter(tab => tab !== id);
  if (active.value === id) active.value = tabs.value[Math.max(0, index - 1)] ?? null;
}

function togglePanel() {
  panelOpen.value = !panelOpen.value;
}

defineExpose<WorkbenchExposed>({ openSurface, closeSurface, togglePanel });

function startResize(event: PointerEvent) {
  if (event.button !== 0) return;
  const handle = event.currentTarget as HTMLElement;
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

const open = computed(() => panelOpen.value && surfaces.length > 0);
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
        :style="{ position: 'absolute', insetBlockStart: '0.75rem', insetInlineEnd: '0.75rem', zIndex: 20 }"
        :aria-label="toggleTitle"
        :title="toggleTitle"
        aria-pressed="false"
        @click="togglePanel"
      >
        <PanelRight aria-hidden="true" />
      </button>
    </div>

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

    <Tabs v-if="open || (keepMounted && surfaces.length)" :value="active" @update:value="selectTab">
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
          <template v-for="id in visibleTabs" :key="id">
            <div
              v-if="surfaceById.get(id)"
              data-slot="workbench-tab"
              :data-active="id === active ? '' : undefined"
              :data-closable="closable(id) ? '' : undefined"
            >
              <TabsTab :value="id">
                <template #render="{ props: part, children }">
                  <button v-bind="part" data-slot="workbench-tab-button" @auxclick="closeWithMiddleClick($event, id)">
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
        <slot :name="`surface-${id}`" :surface="surfaceById.get(id)!">
          <slot name="surface" :surface="surfaceById.get(id)!" />
        </slot>
      </TabsPanel>
      <div v-if="!active && $slots.launcher" data-slot="workbench-panel-body"><slot name="launcher" /></div>
    </Tabs>
  </div>
</template>
