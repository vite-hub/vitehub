<script setup lang="ts">
import { inject, ref } from "vue";
import { syncStatusKey } from "./context.ts";
import type { SyncStatusValue } from "./types.ts";

const status = inject(syncStatusKey, ref<SyncStatusValue>("loading"));
</script>

<template>
  <span data-slot="sync-status-indicator" :data-status="status" aria-hidden="true" />
</template>
