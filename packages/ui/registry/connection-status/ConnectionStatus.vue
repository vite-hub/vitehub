<script setup lang="ts">
import "../core/vitehub.css";
import "./connection-status.css";
import { computed, onBeforeUnmount, provide, ref, watch } from "vue";
import ConnectionStatusIndicator from "./ConnectionStatusIndicator.vue";
import ConnectionStatusLabel from "./ConnectionStatusLabel.vue";
import { connectionStateKey } from "./context.ts";
import type { ConnectionStatusProps, ConnectionStatusSlots, ConnectionStatusState } from "./types.ts";

const { status, delay = 1_500 } = defineProps<ConnectionStatusProps>();
defineSlots<ConnectionStatusSlots>();

const joined = ref(status === "connected");
const lost = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
// A provider that retries alternates between "disconnected" and "connecting": time the drop from leaving "connected".
watch(() => status, (next, previous) => {
  if (next === "connected") {
    clearTimeout(timer);
    joined.value = true;
    lost.value = false;
  }
  else if (previous === "connected") {
    timer = setTimeout(() => (lost.value = true), delay);
  }
});
onBeforeUnmount(() => clearTimeout(timer));
const state = computed<ConnectionStatusState>(() => (!joined.value ? "connecting" : lost.value ? "reconnecting" : "connected"));
provide(connectionStateKey, state);
</script>

<template>
  <div data-slot="connection-status" :data-status="state" role="status">
    <slot :state="state">
      <ConnectionStatusIndicator />
      <ConnectionStatusLabel />
    </slot>
  </div>
</template>
