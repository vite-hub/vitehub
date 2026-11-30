<script setup lang="ts">
import { SyncStatus, SyncStatusIndicator, SyncStatusLabel } from "../sync-status/index.ts";
</script>

<template>
  <div data-slot="example-sync-status" style="display: flex; flex-direction: column; gap: 0.5rem">
    <SyncStatus status="loading" />
    <SyncStatus status="synchronizing" />
    <SyncStatus status="synchronized" />
    <SyncStatus status="error" />
    <SyncStatus status="synchronized">
      <SyncStatusIndicator />
      <SyncStatusLabel>Saved 2 min ago</SyncStatusLabel>
    </SyncStatus>
  </div>
</template>
