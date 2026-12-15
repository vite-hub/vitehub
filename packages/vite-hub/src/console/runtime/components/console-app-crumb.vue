<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";

import { useConsoleApp } from "../client/app-identity";
import { resolveConsoleRouteName } from "../console-route";
import ConsoleAppLogo from "./console-app-logo.vue";
import ConsoleBadge from "./console-badge.vue";

const local = import.meta.env.MODE === "console-local";
const app = useConsoleApp();
const route = useRoute();
const overview = computed(() => ({ name: resolveConsoleRouteName(route.name, "vitehub-console") }));
</script>

<template>
  <RouterLink :to="overview" class="vitehub-app-crumb">
    <ConsoleAppLogo :app="app" class="vitehub-app-crumb__logo" />
    <span class="truncate">{{ app.name }}</span>
  </RouterLink>
  <ConsoleBadge v-if="local" class="shrink-0" size="sm" label="Local" />
  <span class="hidden text-sm font-normal text-dimmed sm:inline" aria-hidden="true">/</span>
</template>

<style>
.vitehub-app-crumb {
  align-items: center;
  border-radius: 0.375rem;
  color: var(--muted-foreground);
  display: none;
  flex-shrink: 0;
  font-size: 0.875rem;
  font-weight: 400;
  gap: 0.5rem;
  max-width: 12rem;
}

.vitehub-app-crumb:hover {
  color: var(--foreground);
}

@media (min-width: 40rem) {
  .vitehub-app-crumb {
    display: inline-flex;
  }
}

.vitehub-app-crumb .vitehub-app-crumb__logo {
  border-radius: 0.25rem;
  font-size: 0.5625rem;
  height: 1.125rem;
  width: 1.125rem;
}
</style>
