<script setup lang="ts">
import "./connection-status-example.css";
import { ref } from "vue";
import { Button } from "../button/index.ts";
import { ConnectionStatus, ConnectionStatusIndicator, ConnectionStatusLabel } from "../connection-status/index.ts";

const online = ref(true);
</script>

<template>
  <div data-slot="example-connection-status" class="example-connection-status">
    <ConnectionStatus status="connecting" />
    <ConnectionStatus status="connected" />
    <ConnectionStatus status="connected">
      <template #default="{ state }">
        <ConnectionStatusIndicator />
        <ConnectionStatusLabel>{{ state === "connected" ? "Live" : state }}</ConnectionStatusLabel>
      </template>
    </ConnectionStatus>
    <ConnectionStatus :status="online ? 'connected' : 'disconnected'" />
    <div data-slot="example-connection-status-actions"><Button size="sm" :label="online ? 'Disconnect' : 'Connect'" @click="online = !online" /></div>
  </div>
</template>
