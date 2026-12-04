<script setup lang="ts">
import { inject, ref } from "vue";
import { MorphText } from "../motion/index.ts";
import { syncStatusKey } from "./context.ts";
import type { SyncStatusLabelSlots, SyncStatusValue } from "./types.ts";

defineSlots<SyncStatusLabelSlots>();
const status = inject(syncStatusKey, ref<SyncStatusValue>("loading"));
const labels: Record<SyncStatusValue, string> = {
  error: "Not saved",
  loading: "Loading",
  synchronized: "Saved",
  synchronizing: "Saving",
};
</script>

<template>
  <span data-slot="sync-status-label" :data-status="status">
    <slot :status="status"><MorphText :text="labels[status]" /></slot>
  </span>
</template>
