<script setup lang="ts">
import type { TraceIconSlots } from "./types.ts";

defineOptions({ name: "TraceIcon" });
defineSlots<TraceIconSlots>();
</script>

<template>
  <span data-slot="trace-icon" aria-hidden="true"><slot /></span>
</template>
