<script setup lang="ts">
import { computed, inject } from "vue";

import { consoleAppearanceKey, consoleAppearanceOptions, consoleAppearances } from "../client/appearance";
import { consoleExportItem } from "../client/download";
import { consoleDocsItem } from "../client/sidebar";
import ConsoleSidebarItem from "./console-sidebar-item.vue";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";

const appearance = inject(consoleAppearanceKey, undefined);
const items = computed<ConsoleMenuItem[][]>(() => [
  appearance
    ? [
        { type: "label", label: "Theme" },
        ...consoleAppearances.map((option): ConsoleMenuItem => ({
          type: "checkbox",
          icon: consoleAppearanceOptions[option].icon,
          label: consoleAppearanceOptions[option].label,
          checked: appearance.preference.value === option,
          onSelect: () => appearance.select(option),
        })),
      ]
    : [],
  [consoleExportItem, consoleDocsItem],
].filter(group => group.length));
</script>

<template>
  <ConsoleMenu :items="items" :content="{ side: 'top', align: 'start', sideOffset: 4 }" :ui="{ content: 'w-56' }">
    <ConsoleSidebarItem icon-only label="Preferences" icon="i-lucide-settings-2" />
  </ConsoleMenu>
</template>
