<script setup lang="ts">
import { Status } from "@vite-hub/ui";
import { computed } from "vue";
import { useRoute } from "vue-router";

import { consoleDocumentStateColor, consoleDocumentStateLabel } from "../client/documents";
import { resolveConsoleRouteName } from "../console-route";
import { consoleSectionRouteName } from "../sections";
import ConsoleRelativeTime from "./console-relative-time.vue";

import type { ConsoleDocumentOverview } from "../client/documents";
import type { ConsoleDocumentCollection } from "../definitions";

const props = defineProps<{
  compact?: boolean;
  overview?: ConsoleDocumentOverview;
  section: string;
  singletons: readonly ConsoleDocumentCollection[];
}>();

const route = useRoute();
const rows = computed(() => {
  const overview = new Map(props.overview?.collections.map(entry => [entry.name, entry]));
  return props.singletons.map(singleton => {
    const entry = overview.get(singleton.name);
    const state = (["deleted", "changed", "draft", "published"] as const).find(key => entry?.states[key]);
    const updatedAt = entry?.changes[0]?.updatedAt ?? entry?.recent?.[0]?.updatedAt;
    return { singleton, state, updatedAt };
  });
});

function editorRoute(name: string) {
  return { name: resolveConsoleRouteName(route.name, consoleSectionRouteName(props.section)), params: { collection: name, document: [] }, query: {} };
}
</script>

<template>
  <ul class="@container -mx-3 divide-y divide-default border-y border-default">
    <li v-for="{ singleton, state, updatedAt } in rows" :key="singleton.name" class="flex items-center">
      <RouterLink :to="editorRoute(singleton.name)" data-focus-inset class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 hover:bg-elevated" :class="compact ? 'min-h-11' : 'min-h-14'">
        <span class="min-w-0" :class="compact ? 'flex flex-auto flex-wrap items-baseline gap-x-2 @sm:flex-1' : 'grid basis-full @lg:flex-1'">
          <span class="wrap-anywhere text-sm font-medium text-highlighted">{{ singleton.label }}</span>
          <span class="font-mono text-xs wrap-anywhere text-muted">{{ singleton.url ?? singleton.path }}</span>
        </span>
        <span v-if="!singleton.access.write" class="shrink-0 text-xs text-dimmed">Read-only</span>
        <Status v-if="state" class="shrink-0" :tone="consoleDocumentStateColor(state)" :label="consoleDocumentStateLabel(state)" />
        <Status v-else-if="overview" class="shrink-0" tone="neutral" label="Not created" />
        <span class="hidden w-16 shrink-0 text-right text-xs whitespace-nowrap text-muted @sm:inline">
          <ConsoleRelativeTime v-if="updatedAt" :value="updatedAt" />
        </span>
      </RouterLink>
      <slot :singleton="singleton" />
    </li>
  </ul>
</template>
