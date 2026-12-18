<script setup lang="ts">
import { useConsoleDashboard } from "./console-dashboard";
import Icon from "./console-icon.vue";

defineProps<{ title: string }>();

const dashboard = useConsoleDashboard();
</script>

<template>
  <button
    type="button"
    class="vitehub-section-toggle"
    :aria-label="`${title}, open section navigation`"
    :aria-expanded="dashboard.sidebarOpen.value"
    @click="dashboard.toggleSidebar()"
  >
    <span class="truncate">{{ title }}</span>
    <Icon name="i-lucide-chevron-down" class="size-4 shrink-0 text-muted" aria-hidden="true" />
  </button>
</template>

<style>
.vitehub-section-toggle {
  align-items: center;
  border-radius: var(--radius);
  color: var(--foreground);
  display: inline-flex;
  font-size: 0.875rem;
  font-weight: 600;
  gap: 0.375rem;
  height: 2rem;
  margin-inline-start: -0.625rem;
  min-width: 0;
  padding-inline: 0.625rem;
}

.vitehub-section-toggle:hover {
  background: var(--ui-bg-elevated);
}
</style>
