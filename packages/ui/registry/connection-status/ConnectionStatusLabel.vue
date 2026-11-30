<script setup lang="ts">
import { inject, ref } from "vue";
import { connectionStateKey } from "./context.ts";
import type { ConnectionStatusLabelSlots, ConnectionStatusState } from "./types.ts";

defineSlots<ConnectionStatusLabelSlots>();
const state = inject(connectionStateKey, ref<ConnectionStatusState>("connecting"));
const labels: Record<ConnectionStatusState, string> = {
  connected: "Connected",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
};
</script>

<template>
  <span data-slot="connection-status-label" :data-status="state"><slot :state="state">{{ labels[state] }}</slot></span>
</template>
