<script setup lang="ts">
import { TraceRun, type TraceRunView } from "@vite-hub/ui";
import { TraceRun as RegistryTraceRun } from "../registry/trace-run/index.ts";

defineProps<{ runtimeRun: TraceRunView }>();

const registryRun = {
  id: "example",
  status: "completed",
  steps: [{ id: "read", name: "Read files", status: "completed" }],
};
</script>

<template>
  <TraceRun :run="runtimeRun">
    <template #title="{ run }">{{ run.startTime }}</template>
    <template #step="{ step }">{{ step.events.length }}</template>
  </TraceRun>
  <RegistryTraceRun :run="registryRun">
    <template #title="{ run }">{{ run.id }}</template>
    <template #step="{ step }">{{ step.name }}</template>
  </RegistryTraceRun>
</template>
