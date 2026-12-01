<script setup lang="ts">
import { Calendar } from "../calendar/index.ts";
import { ref } from "vue";

const day = ref<string | null>("2026-11-16");
</script>

<template>
  <div data-slot="example-calendar" style="display: flex; gap: 0.75rem">
    <Calendar v-model="day" min="2026-11-02" />
  </div>
</template>
