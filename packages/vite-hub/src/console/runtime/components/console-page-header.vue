<script setup lang="ts">
import type { RouteLocationRaw } from "vue-router";
import ConsoleSidebarTrigger from "./console-sidebar-trigger.vue";
import ConsoleAppCrumb from "./console-app-crumb.vue";
import Icon from "./console-icon.vue";
import ConsoleDashboardNavbar from "./console-dashboard-navbar.vue";
import { useConsoleDashboard } from "./console-dashboard";

/**
 * The header of every Console page: the sidebar button, the app, the pages above this one, the title, a quiet mono
 * description such as a collection's glob or a store name, the tabs of the page, and the actions on the right. Content,
 * KV, Database, Blob, and the contributed sections share it, so titles keep one weight, one height, and one place for the
 * next action.
 *
 * Ancestors hide on small screens; Back then leads one level up. A `UTabs` view switch goes in the `tabs` slot, after the
 * title, never in `right`. Tabs keep their full labels. On a phone they move to their own row under the title, without
 * their icons.
 *
 * On a phone, a page with a section sidebar shows its title as the button that opens that sidebar, and a button in
 * `right` with `data-compact` shows only its icon. Its label stays its accessible name. Leave the primary action without
 * it.
 */
withDefaults(defineProps<{
  /** One level up. Pages with ancestors usually pass the last one. */
  back?: { label: string, to: RouteLocationRaw };
  /** Shown after the title on wide screens, such as `posts/**\/*.md`. */
  description?: string;
  title: string;
  /** Pages above this one, outermost first. */
  trail?: readonly { label: string, to: RouteLocationRaw }[];
  /** Show the button that opens the section sidebar on small screens. Pages without a sidebar turn it off. */
  toggle?: boolean;
}>(), { toggle: true, trail: () => [] });

const dashboard = useConsoleDashboard();
</script>

<template>
  <ConsoleDashboardNavbar
    class="vitehub-page-header"
    :class="{ 'vitehub-page-header--sections': toggle }"
    left-class="self-stretch"
    :toggle="toggle"
    toggle-label="Open section navigation"
    toggle-class="max-sm:hidden"
  >
    <template #leading>
      <span class="contents" :class="{ 'max-sm:hidden': toggle }">
        <ConsoleSidebarTrigger />
      </span>
      <RouterLink v-if="back" data-slot="button" :aria-label="`Back to ${back.label}`" data-variant="ghost" data-size="sm" data-square :to="back.to"><Icon name="i-lucide-arrow-left" data-slot="leadingIcon" /></RouterLink>
      <button
        v-if="toggle"
        type="button"
        class="vitehub-page-header__section-toggle inline-flex sm:hidden"
        :aria-label="`${title}, open section navigation`"
        :aria-expanded="dashboard.sidebarOpen.value"
        @click="dashboard.toggleSidebar()"
      >
        <span class="truncate">{{ title }}</span>
        <Icon name="i-lucide-chevron-down" class="size-4 shrink-0 text-muted" aria-hidden="true" />
      </button>
    </template>
    <template #title>
      <span class="flex min-w-0 items-center gap-2">
        <ConsoleAppCrumb />
        <template v-for="item in trail" :key="`${item.label}:${JSON.stringify(item.to)}`">
          <RouterLink
            :to="item.to"
            class="hidden max-w-48 shrink-0 truncate rounded-md text-sm font-normal text-muted hover:text-highlighted sm:inline"
          >
            {{ item.label }}
          </RouterLink>
          <span class="hidden text-sm font-normal text-dimmed sm:inline" aria-hidden="true">/</span>
        </template>
        <span class="truncate text-sm font-semibold text-highlighted" :class="{ 'max-sm:sr-only': toggle }">{{ title }}</span>
        <span v-if="description" class="hidden truncate font-mono text-xs font-normal text-dimmed sm:inline">{{ description }}</span>
        <slot name="title-trailing" />
      </span>
    </template>
    <template v-if="$slots.tabs" #trailing>
      <div class="vitehub-page-header__tabs">
        <slot name="tabs" />
      </div>
    </template>
    <template #right>
      <slot name="right" />
    </template>
  </ConsoleDashboardNavbar>
</template>

<style>
.vitehub-page-header [data-slot="title"] {
  flex-shrink: 1000;
  min-width: 3rem;
}

@media (width < 40rem) {
  .vitehub-page-header--sections [data-slot="title"] {
    min-width: 0;
  }
}

.vitehub-page-header__section-toggle {
  align-items: center;
  border-radius: var(--radius);
  color: var(--foreground);
  font-size: 0.875rem;
  font-weight: 600;
  gap: 0.375rem;
  height: 2rem;
  margin-inline-start: -0.625rem;
  min-width: 0;
  padding-inline: 0.625rem;
}

.vitehub-page-header__section-toggle:hover {
  background: var(--ui-bg-elevated);
}

.vitehub-page-header__tabs {
  align-self: stretch;
  display: flex;
  flex: 0 1 auto;
  margin-bottom: -1px;
  margin-inline-start: 0.5rem;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.vitehub-page-header__tabs > [data-slot="tabs"] {
  width: max-content;
}

.vitehub-page-header__tabs :is([data-slot="tabs"], [data-slot="tabs-list"], [data-slot="tabs-tab"]) {
  height: 100%;
}

@media (width < 40rem) {
  .vitehub-page-header:has(.vitehub-page-header__tabs) {
    flex-wrap: wrap;
    height: auto;
    row-gap: 0;
  }

  .vitehub-page-header:has(.vitehub-page-header__tabs) > [data-slot="left"] {
    display: contents;
  }

  .vitehub-page-header:has(.vitehub-page-header__tabs) > [data-slot="right"] {
    height: var(--ui-header-height);
    margin-inline-start: auto;
  }

  .vitehub-page-header__tabs {
    flex-basis: 100%;
    height: 2.5rem;
    margin-inline: -0.75rem;
    order: 1;
    padding-inline: 0.25rem;
  }

  .vitehub-page-header__tabs [data-slot="tabs-tab"] [data-slot="leadingIcon"] {
    display: none;
  }

  .vitehub-page-header [data-slot="right"] [data-compact]:has(> :is([data-slot="leadingIcon"], [data-slot="spinner"])) {
    justify-content: center;
    padding-inline: 0.375rem;
  }

  .vitehub-page-header [data-slot="right"] [data-compact] > [data-slot="label"] {
    clip-path: inset(50%);
    height: 1px;
    overflow: hidden;
    position: absolute;
    white-space: nowrap;
    width: 1px;
  }
}

@media (width < 40rem) and (pointer: coarse) {
  .vitehub-page-header__tabs {
    height: 3rem;
  }
}
</style>
