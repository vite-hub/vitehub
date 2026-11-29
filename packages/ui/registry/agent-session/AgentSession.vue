<script setup lang="ts">
import "../core/vitehub.css";
import "./agent-session.css";
import { Bot, Maximize2, Minimize2, PanelRight, Plus, SquareMenu, X } from "@lucide/vue";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/vue/tabs";
import { computed, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch, type PropType } from "vue";
import AgentSessionTitle from "./AgentSessionTitle.vue";
import { DETAILS_WIDTH, LANE_MAX_WIDTH, PANEL_MIN_WIDTH, readLayout, writeLayout } from "./layout.ts";
import { agentSessionProviderLabel, providerLogo } from "./providers.ts";
import type { AgentSessionEmits, AgentSessionExposed, AgentSessionProps, AgentSessionSlots } from "./types.ts";

defineOptions({ name: "AgentSession", inheritAttrs: false });
const { title, subtitle, provider, surfaces, storageKey, surface, defaultSurface, panelOpen: panelOpenProp, defaultPanelOpen, maximized: maximizedProp, defaultMaximized, defaultDetailsClosed, defaultWidth } = defineProps({
  title: { type: String, required: true },
  subtitle: String,
  provider: String,
  surfaces: { type: Array as PropType<AgentSessionProps["surfaces"]>, default: () => [] },
  storageKey: String,
  surface: { type: [String, null] as PropType<AgentSessionProps["surface"]> },
  defaultSurface: { type: [String, null] as PropType<AgentSessionProps["defaultSurface"]>, default: null },
  panelOpen: { type: Boolean, default: undefined },
  defaultPanelOpen: { type: Boolean, default: false },
  maximized: { type: Boolean, default: undefined },
  defaultMaximized: { type: Boolean, default: false },
  defaultDetailsClosed: { type: Boolean, default: false },
  defaultWidth: { type: Number, default: 560 },
});
const emit = defineEmits<AgentSessionEmits>();
defineSlots<AgentSessionSlots>();

const known = (id: string | null | undefined) => surfaces.some((item) => item.id === id);

const localPanelOpen = ref(defaultPanelOpen);
const panelOpen = computed({
  get: () => panelOpenProp ?? localPanelOpen.value,
  set: (open: boolean) => {
    if (open === (panelOpenProp ?? localPanelOpen.value)) return;
    if (panelOpenProp === undefined) localPanelOpen.value = open;
    emit("update:panelOpen", open);
  },
});
const localMaximized = ref(defaultMaximized);
const maximized = computed({
  get: () => maximizedProp ?? localMaximized.value,
  set: (value: boolean) => {
    if (value === (maximizedProp ?? localMaximized.value)) return;
    if (maximizedProp === undefined) localMaximized.value = value;
    emit("update:maximized", value);
  },
});
const detailsOpen = ref(!defaultDetailsClosed);
const popoverOpen = ref(false);
const detailsId = useId();
const width = ref(defaultWidth);
const initialTabs = (defaultSurface ? [defaultSurface] : []).filter(known);
const tabs = ref<string[]>(initialTabs);
const localActive = ref<string | null>(initialTabs[0] ?? null);
const active = computed({
  get: () => (surface !== undefined ? surface : localActive.value),
  set: (id: string | null) => {
    if (id === (surface !== undefined ? surface : localActive.value)) return;
    if (surface === undefined) localActive.value = id;
    emit("update:surface", id);
  },
});
const visibleTabs = computed(() => (active.value && !tabs.value.includes(active.value) ? [...tabs.value, active.value] : tabs.value));
if (active.value && !tabs.value.includes(active.value)) tabs.value.push(active.value);

const root = useTemplateRef<HTMLElement>("root");
const body = useTemplateRef<HTMLElement>("body");
const details = useTemplateRef<HTMLElement>("details");
const bodyWidth = ref(0);
const rootWidth = ref(0);
const detailsInline = computed(() => bodyWidth.value >= LANE_MAX_WIDTH + DETAILS_WIDTH + 72);
watch(detailsInline, (inline) => {
  if (inline) popoverOpen.value = false;
  stopFollowing();
});

let following = false;
let followFrame = 0;
const detailsInset = () => 0.75 * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
function detailsPlace() {
  const card = details.value;
  const box = body.value?.getBoundingClientRect();
  if (!card || !box) return;
  const end = getComputedStyle(card).direction === "rtl" ? box.left : document.documentElement.clientWidth - box.right;
  Object.assign(card.style, {
    insetBlockEnd: "auto",
    insetBlockStart: `${box.top}px`,
    insetInlineEnd: `${end + detailsInset()}px`,
    insetInlineStart: "auto",
    margin: "0",
    maxHeight: `${box.height - detailsInset()}px`,
  });
}
function followSoon() {
  if (!followFrame) followFrame = requestAnimationFrame(() => {
    followFrame = 0;
    detailsPlace();
  });
}
function stopFollowing() {
  if (!following) return;
  following = false;
  cancelAnimationFrame(followFrame);
  followFrame = 0;
  window.removeEventListener("scroll", followSoon, true);
  window.removeEventListener("resize", followSoon);
  for (const name of ["inset-block-end", "inset-block-start", "inset-inline-end", "inset-inline-start", "margin", "max-height"]) details.value?.style.removeProperty(name);
}
function checkDetailsPlace() {
  const card = details.value;
  const box = body.value?.getBoundingClientRect();
  if (following || !card || !box || !card.matches(":popover-open")) return;
  const at = card.getBoundingClientRect();
  const endGap = getComputedStyle(card).direction === "rtl" ? at.left - box.left : box.right - at.right;
  if (Math.abs(at.top - box.top) < 1 && Math.abs(endGap - detailsInset()) < 1) return;
  following = true;
  detailsPlace();
  window.addEventListener("scroll", followSoon, { capture: true, passive: true });
  window.addEventListener("resize", followSoon, { passive: true });
}
function detailsToggled(event: Event) {
  const state = (event as ToggleEvent).newState;
  popoverOpen.value = state === "open";
  if (state === "open") requestAnimationFrame(checkDetailsPlace);
  else stopFollowing();
}

watch([panelOpen, detailsOpen, width, tabs, active, maximized], () => {
  writeLayout(storageKey, {
    panelOpen: panelOpen.value,
    detailsOpen: detailsOpen.value,
    width: width.value,
    tabs: visibleTabs.value,
    active: active.value,
    maximized: maximized.value,
  });
}, { deep: true });
watch([() => surface, () => surfaces], ([id]) => {
  if (id === undefined || (id !== null && !known(id))) return;
  if (id && !tabs.value.includes(id)) tabs.value = [...tabs.value, id];
}, { immediate: true });

let observer: ResizeObserver | undefined;
onMounted(() => {
  const stored = readLayout(storageKey);
  localPanelOpen.value = stored.panelOpen ?? localPanelOpen.value;
  detailsOpen.value = stored.detailsOpen ?? detailsOpen.value;
  localMaximized.value = stored.maximized ?? localMaximized.value;
  width.value = stored.width ?? width.value;
  if (stored.tabs) tabs.value = stored.tabs.filter(known);
  if (known(stored.active)) localActive.value = stored.active ?? null;
  else if (stored.tabs) localActive.value = tabs.value[0] ?? null;
  if (active.value && !tabs.value.includes(active.value)) tabs.value = [...tabs.value, active.value];
  observer = new ResizeObserver(() => {
    bodyWidth.value = body.value?.clientWidth ?? 0;
    rootWidth.value = root.value?.clientWidth ?? 0;
    if (following) followSoon();
  });
  if (body.value) observer.observe(body.value);
  if (root.value) observer.observe(root.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  stopFollowing();
});

function openSurface(id: string) {
  if (!tabs.value.includes(id)) tabs.value = [...tabs.value, id];
  active.value = id;
  panelOpen.value = true;
}

function closeSurface(id: string) {
  const index = visibleTabs.value.indexOf(id);
  tabs.value = visibleTabs.value.filter((tab) => tab !== id);
  if (active.value === id) active.value = tabs.value[Math.max(0, index - 1)] ?? null;
}

function togglePanel() {
  const open = !panelOpen.value;
  if (!open) maximized.value = false;
  panelOpen.value = open;
}

defineExpose<AgentSessionExposed>({ openSurface, closeSurface, togglePanel });

function startResize(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement;
  const startX = event.clientX;
  const startWidth = width.value;
  handle.setPointerCapture(event.pointerId);
  const move = (next: PointerEvent) => {
    const max = Math.max(PANEL_MIN_WIDTH, rootWidth.value - 360);
    width.value = Math.round(Math.min(max, Math.max(PANEL_MIN_WIDTH, startWidth + startX - next.clientX)));
  };
  const stop = () => {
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
  if (event.key === "ArrowLeft") width.value += step;
  else if (event.key === "ArrowRight") width.value = Math.max(PANEL_MIN_WIDTH, width.value - step);
  else return;
  event.preventDefault();
}

function launcherKeys(event: KeyboardEvent) {
  const match = surfaces.find((item) => item.shortcut?.toLowerCase() === event.key.toLowerCase());
  if (!match) return;
  event.preventDefault();
  openSurface(match.id);
}

const open = computed(() => panelOpen.value && surfaces.length > 0);
const showDetails = computed(() => detailsInline.value ? detailsOpen.value : popoverOpen.value);
const current = computed(() => surfaces.find((item) => item.id === active.value));
const surfaceById = computed(() => new Map(surfaces.map((item) => [item.id, item])));
const closable = computed(() => visibleTabs.value.length > 1);
const logo = computed(() => (provider ? providerLogo(provider) : undefined));
const panelLabel = computed(() => (panelOpen.value ? "Close the right panel" : "Open the right panel"));
const detailsPressed = computed(() => (detailsInline.value ? detailsOpen.value : popoverOpen.value));

function selectTab(id: string | null) {
  active.value = id;
}

function closeWithMiddleClick(event: MouseEvent, id: string) {
  if (closable.value && event.button === 1) closeSurface(id);
}
</script>

<template>
  <section
    ref="root"
    v-bind="$attrs"
    data-slot="agent-session"
    :aria-label="($attrs['aria-label'] as string | undefined) ?? title"
    :data-panel-open="open ? '' : undefined"
    :data-maximized="open && maximized ? '' : undefined"
    :data-details="$slots.details && showDetails ? (detailsInline ? 'inline' : 'popover') : undefined"
    :style="{ '--vh-agent-panel-width': `${width}px` }"
  >
    <div data-slot="agent-session-main">
      <header data-slot="agent-session-header">
        <div data-slot="agent-session-heading">
          <slot name="heading">
            <AgentSessionTitle>{{ title }}</AgentSessionTitle>
            <span v-if="provider" data-slot="agent-session-provider" :data-provider="provider">
              <svg v-if="logo" data-slot="agent-session-provider-logo" aria-hidden="true" fill="currentColor" :viewBox="logo.viewBox" xmlns="http://www.w3.org/2000/svg"><path :d="logo.path" /></svg>
              <Bot v-else aria-hidden="true" />
              <span>{{ agentSessionProviderLabel(provider) }}</span>
            </span>
            <span v-if="subtitle" data-slot="agent-session-subtitle">{{ subtitle }}</span>
          </slot>
        </div>
        <div data-slot="agent-session-controls">
          <slot name="actions" />
          <button
            v-if="$slots.details && detailsInline"
            type="button"
            data-slot="agent-session-details-toggle"
            aria-label="Session details"
            title="Session details"
            :aria-pressed="detailsPressed ? 'true' : 'false'"
            @click="detailsOpen = !detailsOpen"
          >
            <SquareMenu aria-hidden="true" />
          </button>
          <button
            v-else-if="$slots.details"
            type="button"
            data-slot="agent-session-details-toggle"
            aria-label="Session details"
            title="Session details"
            :aria-pressed="detailsPressed ? 'true' : 'false'"
            :popovertarget="detailsId"
          >
            <SquareMenu aria-hidden="true" />
          </button>
          <button
            v-if="!open && surfaces.length"
            type="button"
            data-slot="agent-session-panel-toggle"
            :aria-label="panelLabel"
            :title="panelLabel"
            :aria-pressed="panelOpen ? 'true' : 'false'"
            @click="togglePanel"
          >
            <PanelRight aria-hidden="true" />
          </button>
        </div>
      </header>
      <div ref="body" data-slot="agent-session-body">
        <slot name="body">
          <div data-slot="agent-session-scroll">
            <div data-slot="agent-session-lane"><slot /></div>
          </div>
        </slot>
        <aside v-if="$slots.details && detailsInline && detailsOpen" key="inline" data-slot="agent-session-details" aria-label="Session details">
          <div data-slot="agent-session-details-card"><slot name="details" /></div>
        </aside>
        <aside
          v-if="$slots.details && !detailsInline"
          :id="detailsId"
          key="popover"
          ref="details"
          popover="auto"
          data-slot="agent-session-details"
          aria-label="Session details"
          @beforetoggle="detailsToggled"
        >
          <div v-if="popoverOpen" data-slot="agent-session-details-card"><slot name="details" /></div>
        </aside>
      </div>
    </div>
    <div
      v-if="open"
      data-slot="agent-session-resizer"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label="Resize the right panel"
      :aria-valuenow="width"
      @pointerdown="startResize"
      @keydown="resizeWithKeys"
      @dblclick="width = defaultWidth"
    />
    <Tabs v-if="open" :value="active" @update:value="selectTab">
      <template #render="{ props: part, children }">
        <aside v-bind="part" data-slot="agent-session-panel" aria-label="Right panel"><component :is="children" /></aside>
      </template>
      <div data-slot="agent-session-panel-header">
        <TabsList>
          <template #render="{ props: part, children }">
            <div v-bind="part" data-slot="agent-session-tabs"><component :is="children" /></div>
          </template>
          <template v-for="id in visibleTabs" :key="id">
            <div
              v-if="surfaceById.get(id)"
              data-slot="agent-session-tab"
              :data-active="id === active ? '' : undefined"
              :data-closable="closable ? '' : undefined"
            >
              <TabsTab :value="id">
                <template #render="{ props: part, children }">
                  <button v-bind="part" data-slot="agent-session-tab-button" @auxclick="closeWithMiddleClick($event, id)"><component :is="children" /></button>
                </template>
                <component :is="surfaceById.get(id)!.icon" data-slot="agent-session-tab-icon" aria-hidden="true" />
                <span>{{ surfaceById.get(id)!.label }}</span>
              </TabsTab>
              <button
                v-if="closable"
                type="button"
                data-slot="agent-session-tab-close"
                :aria-label="`Close ${surfaceById.get(id)!.label}`"
                @click="closeSurface(id)"
              >
                <X aria-hidden="true" />
              </button>
            </div>
          </template>
          <button
            type="button"
            data-slot="agent-session-new-tab"
            aria-label="Open a surface"
            title="Open a surface"
            :aria-pressed="active === null ? 'true' : 'false'"
            @click="active = null"
          >
            <Plus aria-hidden="true" />
          </button>
        </TabsList>
        <div data-slot="agent-session-controls">
          <button
            type="button"
            data-slot="agent-session-maximize"
            :aria-label="maximized ? 'Restore panel size' : 'Maximize panel'"
            :title="maximized ? 'Restore panel size' : 'Maximize panel'"
            :aria-pressed="maximized ? 'true' : 'false'"
            @click="maximized = !maximized"
          >
            <Minimize2 v-if="maximized" aria-hidden="true" />
            <Maximize2 v-else aria-hidden="true" />
          </button>
          <button
            type="button"
            data-slot="agent-session-panel-toggle"
            :aria-label="panelLabel"
            :title="panelLabel"
            :aria-pressed="panelOpen ? 'true' : 'false'"
            @click="togglePanel"
          >
            <PanelRight aria-hidden="true" />
          </button>
        </div>
      </div>
      <TabsPanel v-if="current" :key="current.id" :value="current.id">
        <template #render="{ props: part, children }">
          <div v-bind="part" data-slot="agent-session-panel-body"><component :is="children" /></div>
        </template>
        <slot :name="`surface-${current.id}`" :surface="current">
          <slot name="surface" :surface="current" />
        </slot>
      </TabsPanel>
      <div v-else data-slot="agent-session-panel-body">
        <div data-slot="agent-session-launcher" tabindex="0" aria-label="Open a surface" @keydown="launcherKeys">
          <div data-slot="agent-session-launcher-inner">
            <h3 data-slot="agent-session-launcher-title">Open a surface</h3>
            <div data-slot="agent-session-launcher-list">
              <button v-for="item in surfaces" :key="item.id" type="button" data-slot="agent-session-launcher-item" @click="openSurface(item.id)">
                <component :is="item.icon" aria-hidden="true" />
                <span data-slot="agent-session-launcher-label">{{ item.label }}</span>
                <kbd v-if="item.shortcut" data-slot="agent-session-kbd">{{ item.shortcut.toUpperCase() }}</kbd>
              </button>
            </div>
          </div>
        </div>
      </div>
    </Tabs>
  </section>
</template>
