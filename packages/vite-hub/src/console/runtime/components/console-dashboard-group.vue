<script setup lang="ts">
import { provideConsoleDashboard } from "./console-dashboard";

/**
 * The full-screen frame of a Console dashboard: its panels and sidebars sit in one row. Sidebars inside keep their size
 * and collapsed state in `localStorage` under `storageKey`, in `unit`.
 */
const props = withDefaults(defineProps<{ storageKey: string; unit?: "rem" | "%" | "px" }>(), { unit: "rem" });

provideConsoleDashboard(props.storageKey, props.unit);
</script>

<template>
  <div class="fixed inset-0 flex overflow-hidden">
    <slot />
  </div>
</template>
