<script setup lang="ts">
import { TimeInput } from "../time-input/index.ts";
import { ref } from "vue";

const at = ref<string | null>("09:30");
</script>

<template>
  <div data-slot="example-time-input" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem">
    <TimeInput v-model="at" :hour-cycle="24" aria-label="Run at" />
    <TimeInput granularity="second" size="sm" aria-label="Timeout" />
  </div>
</template>
