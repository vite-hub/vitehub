<script setup lang="ts">
import { PrimitiveRailSidebar } from "@vite-hub/ui/primitive-rail";
import { useMediaQuery, useStorage } from "@vueuse/core";
import { computed, onScopeDispose, ref, watch } from "vue";
import { useRoute } from "vue-router";

import { useConsoleDashboard } from "./console-dashboard";

/**
 * The sidebar of one Console section. It shows in the sidebar of the rail layout of the Console, between the icon rail
 * and the page. From `breakpoint` it is a column that the handle resizes between `minSize` and `maxSize` and that a
 * double click on the handle resets to `defaultSize`, in the unit of the group. With `collapsible`, dragging it narrow
 * collapses it to `collapsedSize`. The size and the collapsed state stay in `localStorage`. Below `breakpoint` it opens
 * over the page, beside the icon rail, with `v-model:open`, and closes when the route changes. The `header`, default,
 * and `footer` slots get `collapsed` and `collapse`. `headerClass` replaces the header classes.
 */
export interface ConsoleDashboardSidebarProps {
  id: string;
  breakpoint?: "md" | "lg";
  defaultSize?: number;
  minSize?: number;
  maxSize?: number;
  collapsedSize?: number;
  resizable?: boolean;
  collapsible?: boolean;
  autoClose?: boolean;
  headerClass?: string;
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<ConsoleDashboardSidebarProps>(), {
  breakpoint: "lg",
  defaultSize: 15,
  minSize: 10,
  maxSize: 20,
  collapsedSize: 0,
  autoClose: true,
});
const open = defineModel<boolean>("open", { default: false });
const collapsed = defineModel<boolean>("collapsed", { default: false });
const slots = defineSlots<{
  header?(props: { collapsed: boolean; collapse: (value?: boolean) => void }): unknown;
  default?(props: { collapsed: boolean; collapse: (value?: boolean) => void }): unknown;
  footer?(props: { collapsed: boolean; collapse: (value?: boolean) => void }): unknown;
}>();

const dashboard = useConsoleDashboard();
const route = useRoute();
const id = `${dashboard.storageKey}-sidebar-${props.id}`;
const el = ref<HTMLElement>();
const drawer = useMediaQuery(props.breakpoint === "md" ? "(max-width: 47.999rem)" : "(max-width: 63.999rem)");

interface Stored { size: number; collapsed: boolean }
const initial: Stored = { size: props.defaultSize, collapsed: collapsed.value };
const stored = props.resizable || props.collapsible ? useStorage<Stored>(id, initial) : ref<Stored>(initial);

const isCollapsed = computed({
  get: () => stored.value?.collapsed ?? initial.collapsed,
  set(value: boolean) {
    if (!props.collapsible) return;
    collapsed.value = value;
    stored.value = { ...initial, ...stored.value, collapsed: value };
  },
});
const size = computed({
  get: () => stored.value?.size ?? props.defaultSize,
  set(value: number) {
    stored.value = { ...initial, ...stored.value, size: value };
  },
});
const previousSize = ref(props.defaultSize);
const width = computed(() => `${(isCollapsed.value ? props.collapsedSize : size.value) || 0}${dashboard.unit}`);
const shownCollapsed = computed(() => !drawer.value && isCollapsed.value);
const dragging = ref(false);

function collapse(value?: boolean) {
  if (!props.collapsible) return;
  const next = value ?? !isCollapsed.value;
  if (next && !isCollapsed.value) previousSize.value = size.value;
  else if (!next && isCollapsed.value) size.value = previousSize.value;
  isCollapsed.value = next;
}

if (stored.value?.collapsed) collapsed.value = true;
watch(collapsed, (value) => {
  if (props.collapsible && stored.value?.collapsed !== value) isCollapsed.value = value;
});
watch(open, value => (dashboard.sidebarOpen.value = value), { immediate: true });
watch(dashboard.sidebarOpen, value => (open.value = value));
watch(drawer, value => (dashboard.sidebarDrawer.value = value), { immediate: true });
watch(isCollapsed, value => (dashboard.sidebarCollapsed.value = value), { immediate: true });
watch(() => route?.fullPath, () => {
  if (props.autoClose) open.value = false;
});
onScopeDispose(dashboard.register({ toggle: () => (open.value = !open.value), collapse: value => (isCollapsed.value = value) }));
onScopeDispose(() => {
  dashboard.sidebarOpen.value = false;
  dashboard.sidebarDrawer.value = false;
});

function resize(clientX: number, startX: number, startWidth: number, rootFontSize: number) {
  if (!el.value) return;
  const pixels = startWidth + (document.dir === "rtl" ? startX - clientX : clientX - startX);
  const parent = el.value.parentElement?.offsetWidth || 1;
  const value = dashboard.unit === "rem" ? pixels / rootFontSize : dashboard.unit === "px" ? pixels : (pixels / parent) * 100;
  if (props.collapsible && value < props.collapsedSize + 4) {
    collapse(true);
    return;
  }
  if (isCollapsed.value) collapse(false);
  size.value = Math.min(props.maxSize, Math.max(props.minSize, value));
}

function startDrag(startX: number, track: (move: (clientX: number) => void, end: () => void) => void) {
  const startWidth = el.value?.getBoundingClientRect().width;
  if (!startWidth) return;
  const rootFontSize = dashboard.unit === "rem" ? Number.parseFloat(getComputedStyle(document.documentElement).fontSize) : 1;
  dragging.value = true;
  track(clientX => resize(clientX, startX, startWidth, rootFontSize), () => (dragging.value = false));
}

function onMouseDown(event: MouseEvent) {
  if (!props.resizable) return;
  event.preventDefault();
  event.stopPropagation();
  startDrag(event.clientX, (move, end) => {
    const onMove = (next: MouseEvent) => move(next.clientX);
    const onUp = () => {
      end();
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
}

function onTouchStart(event: TouchEvent) {
  const touch = event.touches[0];
  if (!props.resizable || !touch) return;
  event.preventDefault();
  event.stopPropagation();
  startDrag(touch.clientX, (move, end) => {
    const onMove = (next: TouchEvent) => {
      if (next.touches[0]) move(next.touches[0].clientX);
    };
    const onEnd = () => {
      end();
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
    };
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onEnd);
  });
}

function onDoubleClick(event: MouseEvent) {
  if (!props.resizable) return;
  event.preventDefault();
  event.stopPropagation();
  if (isCollapsed.value) collapse(false);
  size.value = props.defaultSize;
}
</script>

<template>
  <PrimitiveRailSidebar>
    <div
      :id="id"
      ref="el"
      data-slot="root"
      v-bind="$attrs"
      :data-collapsed="shownCollapsed"
      :data-dragging="dragging"
      :data-drawer="drawer ? '' : undefined"
      class="relative flex min-h-0 shrink-0 flex-col border-e border-default"
      :class="drawer ? 'w-full' : 'w-(--width) min-w-16'"
      :style="{ '--width': width }"
    >
      <div v-if="slots.header" data-slot="header" :class="headerClass ?? 'flex h-(--ui-header-height) shrink-0 items-center gap-1.5 px-4'">
        <slot name="header" :collapsed="shownCollapsed" :collapse="collapse" />
      </div>
      <div data-slot="body" class="flex flex-1 flex-col gap-0 overflow-hidden p-0">
        <slot :collapsed="shownCollapsed" :collapse="collapse" />
      </div>
      <div v-if="slots.footer" data-slot="footer" class="flex shrink-0 items-center gap-1.5 px-4 py-2">
        <slot name="footer" :collapsed="shownCollapsed" :collapse="collapse" />
      </div>
    </div>

    <div
      v-if="resizable && !drawer"
      role="separator"
      :aria-controls="id"
      data-slot="handle"
      class="relative cursor-ew-resize touch-none select-none before:absolute before:inset-y-0 before:-right-1.5 before:-left-1.5 before:z-1"
      @mousedown="onMouseDown"
      @touchstart="onTouchStart"
      @dblclick="onDoubleClick"
    />
  </PrimitiveRailSidebar>
</template>
