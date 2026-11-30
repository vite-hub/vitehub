<script setup lang="ts">
import { inject, ref } from "vue";
import { connectionStateKey } from "./context.ts";
import type { ConnectionStatusState } from "./types.ts";

const state = inject(connectionStateKey, ref<ConnectionStatusState>("connecting"));
</script>

<template>
  <span data-slot="connection-status-indicator" :data-status="state" aria-hidden="true" />
</template>
