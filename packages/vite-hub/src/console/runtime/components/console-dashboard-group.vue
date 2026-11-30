<script setup lang="ts">
import { provideConsoleDashboard } from "./console-dashboard";

const props = withDefaults(defineProps<{ storageKey: string; unit?: "rem" | "%" | "px" }>(), { unit: "rem" });

provideConsoleDashboard(props.storageKey, props.unit);
</script>

<template>
  <div class="fixed inset-0 flex overflow-hidden">
    <slot />
  </div>
</template>
