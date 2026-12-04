<script setup lang="ts">
import type { MarkerContentSlots } from "./types.ts";

defineSlots<MarkerContentSlots>();
</script>

<template>
  <span data-slot="marker-content"><slot /></span>
</template>
