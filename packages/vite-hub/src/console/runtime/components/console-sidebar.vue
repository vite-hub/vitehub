<script setup lang="ts">
import { useShortcut } from "@ui-sdk/vue/shortcuts";
import { usePrimitiveRailExpansion, usePrimitiveRailLayout } from "@vite-hub/ui/primitive-rail";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";

import { consoleHomeLink } from "../client/home-link";
import { closeConsoleSidebarDrawer, consoleSidebarDrawer, consoleSidebarLabels, consoleSidebarOpen, consoleSidebarPeek, setConsoleSidebarBeside, toggleConsoleSidebar } from "../client/sidebar";
import ConsoleMark from "./console-mark.vue";
import ConsoleSidebarItem from "./console-sidebar-item.vue";
import ConsoleSidebarTrigger from "./console-sidebar-trigger.vue";
import ConsoleKbd from "./console-kbd.vue";

withDefaults(defineProps<{
  homeHref: string;
  homeLabel: string;
  search?: boolean;
}>(), { search: true });

const emit = defineEmits<{ home: [event: MouseEvent], search: [] }>();

const homeLink = consoleHomeLink();
const ready = ref(false);

const root = useTemplateRef<HTMLElement>("root");
const surface = useTemplateRef<HTMLElement>("surface");

const layout = usePrimitiveRailLayout();
watch(() => Boolean(layout?.sidebar.value && !layout.drawer.value), setConsoleSidebarBeside, { immediate: true });

const peek = usePrimitiveRailExpansion({ item: ".vitehub-sidebar__item", disabled: () => consoleSidebarDrawer.value || consoleSidebarOpen.value });
watch(peek.expanded, (expanded) => { consoleSidebarPeek.value = expanded; }, { immediate: true });

useShortcut("[", toggleConsoleSidebar, { description: "Open or close the sidebar" });

const modal = computed(() => consoleSidebarDrawer.value && consoleSidebarOpen.value);

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && modal.value) closeConsoleSidebarDrawer();
}

let covered: Element[] = [];

function uncover(): void {
  for (const element of covered) element.removeAttribute("inert");
  covered = [];
}

watch(modal, (open) => {
  uncover();
  if (open) {
    const outside = document.querySelectorAll(".vitehub-console__skip-link");
    covered = [...root.value?.parentElement?.children ?? [], ...outside].filter(element => element !== root.value && !element.hasAttribute("inert"));
    for (const element of covered) element.setAttribute("inert", "");
    void nextTick(() => surface.value?.querySelector<HTMLElement>(".vitehub-sidebar__item[aria-current='page'], .vitehub-sidebar__item")?.focus());
    return;
  }
  const active = document.activeElement;
  if (active === document.body || surface.value?.contains(active)) surface.value?.querySelector<HTMLElement>(".vitehub-sidebar-trigger")?.focus();
}, { flush: "post" });

onMounted(() => {
  requestAnimationFrame(() => { ready.value = true; });
  document.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKeydown);
  uncover();
  consoleSidebarPeek.value = false;
  setConsoleSidebarBeside(false);
});
</script>

<template>
  <div
    ref="root"
    class="vitehub-sidebar"
    data-motion-panel
    :data-open="consoleSidebarOpen ? '' : undefined"
    :data-expanded="consoleSidebarLabels ? '' : undefined"
    :data-drawer="consoleSidebarDrawer ? '' : undefined"
    :data-ready="ready ? '' : undefined"
  >
    <!-- A drawer covers the page. A click outside it closes it. -->
    <div v-if="modal" class="vitehub-sidebar__scrim" aria-hidden="true" @click="closeConsoleSidebarDrawer" />
    <nav
      ref="surface"
      class="vitehub-sidebar__surface"
      aria-label="Console"
      :data-motion-panel="consoleSidebarDrawer ? undefined : ''"
      :data-open="consoleSidebarLabels ? '' : undefined"
      v-bind="peek.events"
    >
      <div class="vitehub-sidebar__top">
        <ConsoleSidebarItem class="vitehub-sidebar__brand" :label="homeLabel" :href="homeHref" @click="emit('home', $event)">
          <template #icon><ConsoleMark class="size-4.5 text-highlighted!" /></template>
          <template #trailing>
            <span class="vitehub-sidebar__brand-text" aria-hidden="true">
              <span class="vitehub-sidebar__brand-name">ViteHub</span>
            </span>
          </template>
        </ConsoleSidebarItem>
        <ConsoleSidebarTrigger />
      </div>

      <ConsoleSidebarItem v-if="search" class="vitehub-sidebar__search" label="Search" icon="i-lucide-search" :shortcut="['meta', 'k']" @click="emit('search')">
        <template #trailing>
          <ConsoleKbd value="meta" size="sm" class="vitehub-sidebar__fade pointer-coarse:hidden" /><ConsoleKbd value="k" size="sm" class="vitehub-sidebar__fade pointer-coarse:hidden" />
        </template>
      </ConsoleSidebarItem>

      <slot name="app" />

      <div v-if="search || $slots.app" class="vitehub-sidebar__rule" />
      <div class="vitehub-sidebar__scroll">
        <slot />
      </div>
      <div class="vitehub-sidebar__rule" />
      <ConsoleSidebarItem v-if="homeLink" :label="homeLink.label" icon="i-lucide-arrow-up-right" :href="homeLink.href" />
      <slot name="footer" />
    </nav>
  </div>
</template>

<style>
/*
 * Measures: the rail is 52px and the open sidebar 232px. Rows are 34px with a 9px inset, so an 18px icon sits in the
 * middle of the 52px rail, and it keeps the same place when the sidebar opens. Labels are clipped, not hidden, so the
 * width can change and nothing moves. The sidebar and its surface are panels of the motion layer (`data-motion-panel`),
 * so each width follows the same spring. The open sidebar moves the page. The icon rail under the pointer or the
 * keyboard focus opens only its surface, over the page. A drawer covers the page, so it opens at once, as a dialog does.
 */
.vitehub-sidebar {
  --vitehub-sidebar-rail: 3.25rem;
  --vitehub-sidebar-open: 14.5rem;
  flex: none;
  height: 100%;
  position: relative;
  width: var(--vitehub-sidebar-rail);
  z-index: 20;
}

.vitehub-sidebar[data-open]:not([data-drawer]) {
  width: var(--vitehub-sidebar-open);
}

.vitehub-sidebar__surface {
  background: var(--ui-bg-muted);
  border-inline-end: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 2px;
  inset-block: 0;
  inset-inline-start: 0;
  overflow: hidden;
  padding: 0 0.5rem 0.5rem;
  position: absolute;
  width: var(--vitehub-sidebar-rail);
}

.vitehub-sidebar[data-expanded] .vitehub-sidebar__surface {
  width: var(--vitehub-sidebar-open);
}

.vitehub-sidebar[data-drawer][data-open] .vitehub-sidebar__surface {
  box-shadow: var(--vh-shadow-floating);
}

.vitehub-sidebar__scrim {
  background: color-mix(in oklab, var(--foreground) 20%, transparent);
  inset: 0;
  position: fixed;
}

@media (prefers-reduced-motion: no-preference) {
  .vitehub-sidebar[data-ready] :is(.vitehub-sidebar__label, .vitehub-sidebar__badge, .vitehub-sidebar__fade, .vitehub-sidebar__brand-text, .vitehub-sidebar__group-label, .vitehub-sidebar__group-label::after) {
    transition: opacity 150ms ease-out, color 150ms ease-out;
  }
}

.vitehub-sidebar__top {
  align-items: center;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex: none;
  height: var(--ui-header-height);
  margin: 0 -0.5rem 0.375rem;
  padding: 0 0.5rem;
}

.vitehub-sidebar:not([data-expanded]) .vitehub-sidebar__top {
  flex-direction: column;
  height: auto;
  padding-block: 0.25rem;
}

.vitehub-sidebar__item {
  align-items: center;
  background: none;
  border: 0;
  border-radius: 0.375rem;
  color: var(--muted-foreground);
  display: flex;
  flex: none;
  font-size: 0.8125rem;
  font-weight: 500;
  gap: 0.625rem;
  height: 2.125rem;
  overflow: hidden;
  padding: 0 calc((2.25rem - 1.125rem) / 2);
  text-align: start;
  white-space: nowrap;
  width: 100%;
}

@media (hover: hover) and (pointer: fine) {
  .vitehub-sidebar__item:hover {
    background: var(--muted);
    color: var(--ui-text);
  }
}

.vitehub-sidebar__item[aria-current="page"] {
  background: var(--ui-bg-accented);
  color: var(--foreground);
}

.vitehub-sidebar__icon {
  align-items: center;
  display: inline-flex;
  flex: none;
  height: 1.125rem;
  justify-content: center;
  width: 1.125rem;
}

.vitehub-sidebar__icon > * {
  height: 1.125rem;
  width: 1.125rem;
}

.vitehub-sidebar__label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vitehub-sidebar__badge {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.vitehub-sidebar:not([data-expanded]) :is(.vitehub-sidebar__label, .vitehub-sidebar__badge, .vitehub-sidebar__fade, .vitehub-sidebar__brand-text) {
  opacity: 0;
}

.vitehub-sidebar__brand {
  color: var(--foreground);
  flex-shrink: 1;
  min-width: 0;
}

.vitehub-sidebar__brand:hover {
  background: none;
}

/* The brand row shows its own text, so the label stays for screen readers only. */
.vitehub-sidebar__brand .vitehub-sidebar__label {
  flex: none;
  height: 1px;
  margin: -1px;
  position: absolute;
  width: 1px;
}

.vitehub-sidebar__brand-text {
  align-items: baseline;
  display: flex;
  gap: 0.375rem;
  min-width: 0;
}

.vitehub-sidebar__brand-name {
  color: var(--foreground);
  font-size: 0.875rem;
  font-weight: 600;
}

/* Open, Search looks like a field. Collapsed, it is one more icon. */
.vitehub-sidebar[data-expanded] .vitehub-sidebar__search {
  background: var(--background);
  box-shadow: inset 0 0 0 1px var(--border);
  color: var(--ui-text-dimmed);
}

.vitehub-sidebar[data-expanded] .vitehub-sidebar__search:hover {
  box-shadow: inset 0 0 0 1px var(--ui-border-accented);
}

.vitehub-sidebar__search .vitehub-sidebar__label {
  font-weight: 400;
}

.vitehub-sidebar__search kbd + kbd {
  margin-inline-start: -0.375rem;
}

.vitehub-sidebar__rule {
  background: var(--border);
  flex: none;
  height: 1px;
  margin: 0.375rem 0.25rem;
}

.vitehub-sidebar__scroll {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  margin: 0 -0.5rem;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0 0.5rem;
  scrollbar-width: none;
}

@media (height < 28rem) {
  .vitehub-sidebar__surface {
    overflow-y: auto;
    scrollbar-width: none;
  }

  .vitehub-sidebar[data-open] .vitehub-sidebar__scroll {
    min-height: 4.5rem;
  }

  .vitehub-sidebar:not([data-open]) .vitehub-sidebar__scroll {
    flex: 1 0 auto;
    overflow: visible;
  }
}

.vitehub-sidebar__group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 0.5rem;
}

/* The group label keeps its height in both states. The rail shows a short line in its place. */
.vitehub-sidebar__group-label {
  align-items: center;
  color: var(--ui-text-dimmed);
  display: flex;
  flex: none;
  font-size: 0.75rem;
  height: 1.375rem;
  overflow: hidden;
  padding: 0 calc((2.25rem - 1.125rem) / 2);
  position: relative;
  white-space: nowrap;
}

.vitehub-sidebar__group-label::after {
  background: var(--ui-border-accented);
  content: "";
  height: 1px;
  inset-inline-start: 0.5625rem;
  opacity: 0;
  position: absolute;
  top: 50%;
  width: 1.125rem;
}

.vitehub-sidebar:not([data-expanded]) .vitehub-sidebar__group-label {
  color: transparent;
}

.vitehub-sidebar:not([data-expanded]) .vitehub-sidebar__group-label::after {
  opacity: 1;
}

.vitehub-sidebar__item[data-icon-only] {
  aspect-ratio: 1;
  justify-content: center;
  padding: 0;
  width: auto;
}

.vitehub-sidebar__add {
  background: var(--ui-bg-accented);
  border-radius: 50%;
  color: var(--foreground);
}

/* Touch screens get 44px rows, so taps land. */
@media (pointer: coarse) {
  .vitehub-sidebar__item {
    height: 2.75rem;
    overflow: visible;
    position: relative;
  }

  .vitehub-sidebar__item:not([data-icon-only])::after {
    content: "";
    inset-block: 0;
    inset-inline: -0.28125rem;
    position: absolute;
  }
}
</style>
