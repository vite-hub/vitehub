<script setup lang="ts">
import "./sync-status-example.css";
import { ref } from "vue";
import { Button } from "../button/index.ts";
import { SyncStatus, SyncStatusIndicator, SyncStatusLabel, type SyncStatusValue } from "../sync-status/index.ts";

const order: SyncStatusValue[] = ["synchronizing", "synchronized", "error", "loading"];
const turn = ref(0);
</script>

<template>
  <div data-slot="example-sync-status" class="example-sync-status">
    <SyncStatus status="loading" />
    <SyncStatus status="synchronizing" />
    <SyncStatus status="synchronized" />
    <SyncStatus status="error" />
    <SyncStatus status="synchronized">
      <SyncStatusIndicator />
      <SyncStatusLabel>Saved 2 min ago</SyncStatusLabel>
    </SyncStatus>
    <SyncStatus :status="order[turn % order.length] ?? 'loading'" />
    <div data-slot="example-sync-status-actions"><Button size="sm" label="Next status" @click="turn += 1" /></div>
  </div>
</template>
