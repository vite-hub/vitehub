<script setup lang="ts">
import "../core/vitehub.css";
import "./marker.css";
import type { MarkerSeparatorSlots } from "./types.ts";

defineSlots<MarkerSeparatorSlots>();
</script>

<template>
  <div data-slot="marker-separator">
    <slot />
  </div>
</template>
