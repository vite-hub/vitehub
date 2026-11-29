<script setup lang="ts">
import type { TraceDescriptionSlots } from "./types.ts";

defineOptions({ name: "TraceDescription" });
defineSlots<TraceDescriptionSlots>();
</script>

<template>
  <span data-slot="trace-description"><slot /></span>
</template>
