<script setup lang="ts">
import "../core/vitehub.css";
import "./agent-session.css";
import { Bot, Maximize2, Minimize2, PanelRight, SquareMenu } from "@lucide/vue";
import { Workbench, type WorkbenchExposed } from "../workbench/index.ts";
import { computed, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch, type PropType } from "vue";
import AgentSessionTitle from "./AgentSessionTitle.vue";
import { DETAILS_WIDTH, LANE_MAX_WIDTH, readLayout, writeLayout } from "./layout.ts";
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

const bench = useTemplateRef<WorkbenchExposed>("bench");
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
const body = useTemplateRef<HTMLElement>("body");
const details = useTemplateRef<HTMLElement>("details");
const bodyWidth = ref(0);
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

watch([detailsOpen, maximized], () => {
  writeLayout(storageKey, { detailsOpen: detailsOpen.value, maximized: maximized.value });
});

let observer: ResizeObserver | undefined;
onMounted(() => {
  const stored = readLayout(storageKey);
  localPanelOpen.value = stored.panelOpen ?? localPanelOpen.value;
  detailsOpen.value = stored.detailsOpen ?? detailsOpen.value;
  localMaximized.value = stored.maximized ?? localMaximized.value;
  observer = new ResizeObserver(() => {
    bodyWidth.value = body.value?.clientWidth ?? 0;
    if (following) followSoon();
  });
  if (body.value) observer.observe(body.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  stopFollowing();
});

function openSurface(id: string) {
  bench.value?.openSurface(id);
}

function closeSurface(id: string) {
  bench.value?.closeSurface(id);
}

function togglePanel() {
  const open = !panelOpen.value;
  if (!open) maximized.value = false;
  panelOpen.value = open;
}

defineExpose<AgentSessionExposed>({ openSurface, closeSurface, togglePanel });

function launcherKeys(event: KeyboardEvent) {
  const match = surfaces.find((item) => item.shortcut?.toLowerCase() === event.key.toLowerCase());
  if (!match) return;
  event.preventDefault();
  openSurface(match.id);
}

const open = computed(() => panelOpen.value && surfaces.length > 0);
const showDetails = computed(() => detailsInline.value ? detailsOpen.value : popoverOpen.value);
const logo = computed(() => (provider ? providerLogo(provider) : undefined));
const panelLabel = computed(() => (panelOpen.value ? "Close the right panel" : "Open the right panel"));
const detailsPressed = computed(() => (detailsInline.value ? detailsOpen.value : popoverOpen.value));
</script>

<template>
  <section
    v-bind="$attrs"
    data-slot="agent-session"
    :aria-label="($attrs['aria-label'] as string | undefined) ?? title"
    :data-panel-open="open ? '' : undefined"
    :data-maximized="open && maximized ? '' : undefined"
    :data-details="$slots.details && showDetails ? (detailsInline ? 'inline' : 'popover') : undefined"
  >
    <Workbench
      ref="bench"
      :surfaces="surfaces"
      :surface="surface"
      :default-surface="defaultSurface"
      :panel-open="panelOpen"
      :default-width="defaultWidth"
      :storage-key="storageKey"
      panel-label="The right panel"
      @update:surface="emit('update:surface', $event)"
      @update:panel-open="togglePanel"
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
      <template #panel-controls>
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
      </template>
      <template #surface="{ surface: item }">
        <slot :name="`surface-${item.id}`" :surface="item">
          <slot name="surface" :surface="item" />
        </slot>
      </template>
      <template #launcher>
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
      </template>
    </Workbench>
  </section>
</template>
