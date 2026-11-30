<script setup lang="ts">
import "../core/vitehub.css";
import "./sync-status.css";
import { provide, toRef } from "vue";
import { syncStatusKey } from "./context.ts";
import SyncStatusIndicator from "./SyncStatusIndicator.vue";
import SyncStatusLabel from "./SyncStatusLabel.vue";
import type { SyncStatusProps, SyncStatusSlots } from "./types.ts";

const props = defineProps<SyncStatusProps>();
defineSlots<SyncStatusSlots>();
provide(syncStatusKey, toRef(props, "status"));
</script>

<template>
  <div data-slot="sync-status" :data-status="status" role="status">
    <slot :status="status">
      <SyncStatusIndicator />
      <SyncStatusLabel />
    </slot>
  </div>
</template>
