<script setup lang="ts">
import { ref } from "vue";
import { Button } from "../button/index.ts";
import { ConnectionStatus, ConnectionStatusIndicator, ConnectionStatusLabel } from "../connection-status/index.ts";

const online = ref(true);
</script>

<template>
  <div data-slot="example-connection-status" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.5rem">
    <ConnectionStatus status="connecting" />
    <ConnectionStatus status="connected" />
    <ConnectionStatus status="connected">
      <template #default="{ state }">
        <ConnectionStatusIndicator />
        <ConnectionStatusLabel>{{ state === "connected" ? "Live" : state }}</ConnectionStatusLabel>
      </template>
    </ConnectionStatus>
    <ConnectionStatus :status="online ? 'connected' : 'disconnected'" />
    <Button size="sm" :label="online ? 'Disconnect' : 'Connect'" @click="online = !online" />
  </div>
</template>
