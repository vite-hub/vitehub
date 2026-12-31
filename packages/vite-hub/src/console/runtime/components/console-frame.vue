<script setup lang="ts">
import { PrimitiveRailLayout } from "@vite-hub/ui/primitive-rail";

import type { ConsoleSectionId } from "../sections";
import { isConsoleEmbed } from "../client/embed";
import { provideConsoleDashboard } from "./console-dashboard";
import ConsoleRail from "./console-rail.vue";
import ConsoleToaster from "./console-toaster.vue";

defineProps<{
  active?: ConsoleSectionId;
  sectionsBase: string;
}>();
const embed = isConsoleEmbed();
const dashboard = provideConsoleDashboard("vitehub-console-v3", "rem");
</script>

<template>
  <!-- The icon rail, the sidebar of the open section, and the page. A section puts its sidebar there with ConsoleDashboardSidebar. -->
  <PrimitiveRailLayout v-model:open="dashboard.sidebarOpen.value" class="vitehub-console" :drawer="dashboard.sidebarDrawer.value">
    <template v-if="!embed" #rail>
      <ConsoleRail :active="active" :sections-base="sectionsBase" />
    </template>
    <!-- Every page has a skip target, including pages without a main landmark or heading. -->
    <span id="vitehub-console-content" class="sr-only" tabindex="-1">Page content</span>
    <slot />
  </PrimitiveRailLayout>
  <!-- Console toasts render here, apart from the toaster of a host app. They stay in reach while a drawer covers the page. -->
  <ConsoleToaster />
</template>

<style>
.vitehub-console {
  /* The sidebar brand row, section sidebars, and detail headers use the 52px height of the page header, so their titles
     and hairlines line up. */
  --ui-header-height: 3.25rem;
  height: 100dvh;
  inset: 0;
  min-height: 0;
  overflow: hidden;
  position: fixed;
}

/* The page holds its panels in a row. Each panel scrolls on its own. */
.vitehub-console > .vh-rail-layout__content {
  display: flex;
  overflow: hidden;
}

/* A section sidebar sets its own width, and the handle beside it resizes it. */
.vitehub-console:not([data-drawer]) > .vh-rail-layout__sidebar {
  display: flex;
  overflow: visible;
  width: auto;
}

/* On a narrow screen the open section sidebar shows beside the icon rail, over the page. */
.vitehub-console[data-drawer] {
  --vh-rail-sidebar-width: 20rem;
}

.vitehub-console[data-drawer][data-open] > .vh-rail-layout__sidebar {
  display: flex;
}

.vitehub-console__nav[data-slot="root"] {
  background: var(--ui-bg-muted);
  border-inline-end: 1px solid var(--border);
}

.vitehub-console__nav [data-slot="header"] {
  min-height: var(--ui-header-height);
  padding-inline: 0.5rem;
}

/* A context panel opens with the section title, like the panel headers in Linear and Featurebase. */
.vitehub-console__panel-title {
  align-items: center;
  color: var(--foreground);
  display: flex;
  font-size: 0.875rem;
  font-weight: 600;
  gap: 0.5rem;
  height: 2rem;
  min-width: 0;
  padding-inline: 0.5rem;
}

/*
 * The icon buttons of a panel title, such as Refresh and New chat, are 24px. On a touch screen each one takes the full
 * 44px header height and half of the 8px gap to its neighbors, so taps do not miss and never land on the next button.
 * Devices with only fine pointers keep 24px.
 */
@media (any-pointer: coarse) {
  .vitehub-console__panel-title :is(a, button) {
    position: relative;
  }

  .vitehub-console__panel-title :is(a, button)::before {
    content: "";
    inset: -0.625rem -0.25rem;
    position: absolute;
  }
}
</style>

<style>
/*
 * The section sidebar of every Console section: pages, headings, and grouped rows, such as Content's collections,
 * Database tables, and Definitions. Rows match the rail: 2rem tall, 13px labels, a quiet background on hover and a
 * stronger one on the current row. Rows change at once, without a transition (Rauno: no motion on menus used many times
 * a day).
 */
.vitehub-console__section-nav {
  display: grid;
  gap: 1px;
  overflow-y: auto;
  padding: 0 0.5rem 0.75rem;
}

.vitehub-console__section-link {
  align-items: center;
  border-radius: 0.375rem;
  color: var(--muted-foreground);
  display: flex;
  font-size: 0.8125rem;
  font-weight: 500;
  gap: 0.5rem;
  height: 2rem;
  min-width: 0;
  padding-inline: 0.5rem;
  position: relative;
}

.vitehub-console__section-link.is-wrapping {
  height: auto;
  min-height: 2rem;
  padding-block: 0.375rem;
}

.vitehub-console__section-link:hover {
  background: var(--muted);
  color: var(--ui-text);
}

.vitehub-console__section-link[aria-current="page"],
.vitehub-console__section-link[aria-current="true"] {
  background: var(--ui-bg-accented);
  color: var(--foreground);
}

.vitehub-console__section-nav.is-collapsed .vitehub-console__section-link {
  justify-content: center;
  padding-inline: 0;
}

/* A row with a second line, such as a Definition's source under its name. */
.vitehub-console__section-link.is-detailed {
  height: auto;
  min-height: 2.75rem;
  padding-block: 0.375rem;
}

.vitehub-console__section-icon {
  flex-shrink: 0;
  height: 1rem;
  width: 1rem;
}

/* A collection monogram sits in the same 16px box as a page icon. */
.vitehub-console__collection-mark {
  align-items: center;
  border: 1px solid var(--ui-border-accented);
  border-radius: 0.375rem;
  display: inline-flex;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 0.625rem;
  font-weight: 600;
  height: 1rem;
  justify-content: center;
  line-height: 1;
  min-width: 1rem;
  padding-inline: 0.125rem;
}

.vitehub-console__section-link[aria-current="page"] .vitehub-console__collection-mark {
  border-color: var(--muted-foreground);
  color: var(--foreground);
}

.vitehub-console__section-heading {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  font-weight: 500;
  padding: 0.75rem 0.5rem 0.25rem;
}

.vitehub-console__section-rule {
  border-top: 1px solid var(--border);
  margin: 0.375rem 0.5rem;
}

.vitehub-console__section-hint {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  font-weight: 400;
}

/* Counts are quiet: muted tabular numbers behind a status dot, no filled badge. */
.vitehub-console__pills {
  display: inline-flex;
  flex-shrink: 0;
  gap: 0.5rem;
}

.vitehub-console__pill {
  align-items: center;
  color: var(--ui-text-dimmed);
  display: inline-flex;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  gap: 0.25rem;
}

.vitehub-console__pill-dot {
  border-radius: 9999px;
  height: 0.375rem;
  width: 0.375rem;
}

.vitehub-console__pill-dot.is-draft {
  box-shadow: inset 0 0 0 1px var(--ui-text-dimmed);
}

.vitehub-console__pill-dot.is-changed {
  background: var(--ui-warning);
}

.vitehub-console__collapsed-dot {
  background: var(--ui-warning);
  border-radius: 9999px;
  height: 0.375rem;
  position: absolute;
  right: 0.375rem;
  top: 0.375rem;
  width: 0.375rem;
}
</style>
