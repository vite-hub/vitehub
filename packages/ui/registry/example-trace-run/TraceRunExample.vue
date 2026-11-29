<script setup lang="ts">
import { TraceRun, type TraceRunData } from "../trace-run/index.ts";

const run: TraceRunData = {
  id: "run_8f2c",
  status: "completed",
  durationMs: 1840,
  steps: [
    { id: "read", name: "Read the schedule", status: "completed", durationMs: 12 },
    { id: "send", name: "Send the digest", status: "completed", durationMs: 1828, attributes: { to: "team@example.com", items: 4 } },
  ],
};
</script>

<template>
  <div data-slot="example-trace-run" style="max-width: 32rem">
    <TraceRun :run="run" />
  </div>
</template>
