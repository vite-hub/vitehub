<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";

import { consoleSidebarOpen, toggleConsoleSidebar } from "../client/sidebar";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";
</script>

<template>
  <ConsoleTooltip :text="consoleSidebarOpen ? 'Close sidebar' : 'Open sidebar'" :kbds="['[']">
    <Button
      class="vitehub-sidebar-trigger size-[2.125rem] shrink-0"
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
</template>
