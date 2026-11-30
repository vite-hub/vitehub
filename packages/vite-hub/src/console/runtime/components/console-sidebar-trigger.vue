<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";

import { consoleSidebarOpen, toggleConsoleSidebar } from "../client/sidebar";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";

/** The button at the start of the page header that opens and closes the sidebar, as in shadcn/ui. The `[` key does too. */
</script>

<template>
  <ConsoleTooltip :text="consoleSidebarOpen ? 'Close sidebar' : 'Open sidebar'" :kbds="['[']">
    <Button
      class="vitehub-sidebar-trigger"
      :aria-label="consoleSidebarOpen ? 'Close sidebar' : 'Open sidebar'"
      :aria-expanded="consoleSidebarOpen"
      data-variant="ghost"
      data-size="sm"
      data-square
      @click="toggleConsoleSidebar"
    >
      <Icon name="i-lucide-panel-left" data-slot="leadingIcon" />
    </Button>
  </ConsoleTooltip>
  <span class="vitehub-sidebar-trigger__rule" aria-hidden="true" />
</template>

<style>
.vitehub-sidebar-trigger {
  margin-inline-start: -0.375rem;
}

.vitehub-sidebar-trigger__rule {
  background: var(--border);
  flex: none;
  height: 1rem;
  margin-inline: 0.125rem 0.25rem;
  width: 1px;
}
</style>
