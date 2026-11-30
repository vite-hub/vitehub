<script setup lang="ts">
import { ConnectionStatus, ConnectionStatusIndicator, ConnectionStatusLabel } from "../connection-status/index.ts";
</script>

<template>
  <div data-slot="example-connection-status" style="display: flex; flex-direction: column; gap: 0.5rem">
    <ConnectionStatus status="connecting" />
    <ConnectionStatus status="connected" />
    <ConnectionStatus status="connected">
      <template #default="{ state }">
        <ConnectionStatusIndicator />
        <ConnectionStatusLabel>{{ state === "connected" ? "Live" : state }}</ConnectionStatusLabel>
      </template>
    </ConnectionStatus>
  </div>
</template>
