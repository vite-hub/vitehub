<script setup lang="ts">
import { DateInput } from "../date-input/index.ts";
import { ref } from "vue";

const start = ref<string | null>("2026-11-02");
</script>

<template>
  <div data-slot="example-date-input" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem">
    <DateInput v-model="start" aria-label="Start date" />
    <DateInput size="sm" aria-label="End date" />
    <DateInput default-value="2026-13-40" aria-label="Expiry" invalid />
  </div>
</template>
