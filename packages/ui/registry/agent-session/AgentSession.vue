<script setup lang="ts">
import "../core/vitehub.css";
import "./agent-session.css";
import { Bot, Maximize2, Minimize2, PanelRight, SquareMenu } from "@lucide/vue";
import { Workbench, type WorkbenchExposed } from "../workbench/index.ts";
import { computed, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch, type Component } from "vue";
import AgentSessionTitle from "./AgentSessionTitle.vue";
import { createDetailsCard, detailsFitInline, popoverOpened, surfaceForShortcut } from "./core.ts";
import { readLayout, writeLayout } from "./layout.ts";
import { agentSessionProviderLabel, providerLogo } from "./providers.ts";
import type { AgentSessionEmits, AgentSessionExposed, AgentSessionProps, AgentSessionSlots } from "./types.ts";

defineOptions({ name: "AgentSession", inheritAttrs: false });
const {
  title, subtitle, provider, surfaces = [], storageKey, surface, defaultSurface = null,
  panelOpen: panelOpenProp = undefined, defaultPanelOpen = false,
  maximized: maximizedProp = undefined, defaultMaximized = false,
  defaultDetailsClosed = false, defaultWidth = 560,
} = defineProps<AgentSessionProps<Component>>();
const emit = defineEmits<AgentSessionEmits>();
defineSlots<AgentSessionSlots<Component>>();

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
const card = createDetailsCard({
  body: () => body.value,
  card: () => details.value,
  measured: (width) => { bodyWidth.value = width; },
});
const detailsInline = computed(() => detailsFitInline(bodyWidth.value));
watch(detailsInline, (inline) => {
  if (inline) popoverOpen.value = false;
  card.stop();
});
function detailsToggled(event: Event) {
  const open = popoverOpened(event);
  popoverOpen.value = open;
  card.toggled(open);
}

let unmount: (() => void) | undefined;
onMounted(() => {
  watch(() => storageKey, (key, _, onCleanup) => {
    const stored = readLayout(key);
    localPanelOpen.value = stored.panelOpen ?? defaultPanelOpen;
    detailsOpen.value = stored.detailsOpen ?? !defaultDetailsClosed;
    localMaximized.value = stored.maximized ?? defaultMaximized;
    onCleanup(watch([detailsOpen, maximized], () => {
      writeLayout(key, { detailsOpen: detailsOpen.value, maximized: maximized.value });
    }));
  }, { immediate: true });
  watch(body, () => {
    unmount?.();
    unmount = card.mount();
  }, { immediate: true, flush: "post" });
});
onBeforeUnmount(() => unmount?.());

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
  const match = surfaceForShortcut(surfaces, event.key);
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
      :key="storageKey"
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
