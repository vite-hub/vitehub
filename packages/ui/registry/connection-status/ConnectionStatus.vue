<script setup lang="ts">
import "../core/vitehub.css";
import "./connection-status.css";
import { onBeforeUnmount, provide, ref, watch } from "vue";
import ConnectionStatusIndicator from "./ConnectionStatusIndicator.vue";
import ConnectionStatusLabel from "./ConnectionStatusLabel.vue";
import { connectionStateKey } from "./context.ts";
import { createConnectionState } from "./core.ts";
import type { ConnectionStatusProps, ConnectionStatusSlots, ConnectionStatusState } from "./types.ts";

const { status, delay = 1_500 } = defineProps<ConnectionStatusProps>();
defineSlots<ConnectionStatusSlots>();

const machine = createConnectionState(status, next => (state.value = next));
const state = ref<ConnectionStatusState>(machine.state());
watch(() => status, next => machine.set(next, delay));
onBeforeUnmount(machine.stop);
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
