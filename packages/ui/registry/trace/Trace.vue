<script setup lang="ts">
import "../core/vitehub.css";
import "./trace.css";
import type { TraceSlots } from "./types.ts";

defineOptions({ name: "Trace" });
defineSlots<TraceSlots>();
</script>

<template>
  <div data-slot="trace"><slot /></div>
</template>
