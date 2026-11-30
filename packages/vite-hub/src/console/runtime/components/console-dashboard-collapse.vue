<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";

import { useConsoleDashboard } from "./console-dashboard";
import Icon from "./console-icon.vue";

/** The button that collapses and expands the sidebars of a Console dashboard. */
withDefaults(defineProps<{ size?: "xs" | "sm" }>(), { size: "sm" });

const dashboard = useConsoleDashboard();
</script>

<template>
  <Button
    data-variant="ghost"
    :data-size="size"
    data-square
    :aria-label="dashboard.sidebarCollapsed.value ? 'Expand sidebar' : 'Collapse sidebar'"
    @click="dashboard.collapseSidebar(!dashboard.sidebarCollapsed.value)"
  >
    <Icon :name="dashboard.sidebarCollapsed.value ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'" data-slot="leadingIcon" />
  </Button>
</template>
