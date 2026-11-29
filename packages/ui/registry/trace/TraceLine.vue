<script setup lang="ts">
import type { TraceLineProps, TraceLineSlots } from "./types.ts";

defineOptions({ name: "TraceLine" });
const { status } = defineProps<TraceLineProps>();
defineSlots<TraceLineSlots>();
</script>

<template>
  <span data-slot="trace-line" :data-status="status"><slot /></span>
</template>
