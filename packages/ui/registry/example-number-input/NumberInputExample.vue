<script setup lang="ts">
import { NumberInput } from "../number-input/index.ts";
import { ref } from "vue";

const replicas = ref<number | null>(2);
</script>

<template>
  <div data-slot="example-number-input" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem">
    <NumberInput v-model="replicas" :min="1" :max="10" aria-label="Replicas" />
    <NumberInput :step="0.5" :default-value="1.5" size="sm" aria-label="Memory in GB" />
    <NumberInput :default-value="0" aria-label="Retries" invalid />
  </div>
</template>
