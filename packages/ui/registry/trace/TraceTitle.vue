<script setup lang="ts">
import type { TraceTitleSlots } from "./types.ts";

defineOptions({ name: "TraceTitle" });
defineSlots<TraceTitleSlots>();
</script>

<template>
  <span data-slot="trace-title"><slot /></span>
</template>
