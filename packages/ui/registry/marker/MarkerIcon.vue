<script setup lang="ts">
import type { MarkerIconSlots } from "./types.ts";

defineSlots<MarkerIconSlots>();
</script>

<template>
  <span data-slot="marker-icon" aria-hidden="true"><slot /></span>
</template>
