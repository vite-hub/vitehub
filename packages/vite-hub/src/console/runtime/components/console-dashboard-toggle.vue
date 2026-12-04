<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";

import { useConsoleDashboard } from "./console-dashboard";
import Icon from "./console-icon.vue";

const dashboard = useConsoleDashboard();
</script>

<template>
  <Button
    data-slot="toggle"
    data-variant="ghost"
    data-size="sm"
    data-square
    class="lg:hidden"
    :aria-label="dashboard.sidebarOpen.value ? 'Close sidebar' : 'Open sidebar'"
    @click="dashboard.toggleSidebar()"
  >
    <Icon :name="dashboard.sidebarOpen.value ? 'i-lucide-x' : 'i-lucide-menu'" data-slot="leadingIcon" />
  </Button>
</template>
