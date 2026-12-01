<script setup lang="ts">
import { ref } from "vue";
import { ToolList } from "../tool-list/index.ts";
import type { ToolListTool } from "../tool-list/index.ts";

const tools: ToolListTool[] = [
  {
    name: "read_file",
    description: "Read a file from the workspace.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "The file path." } }, required: ["path"] },
    outputSchema: { type: "string" },
  },
  { name: "run_tests", description: "Run the tests of one package.", inputSchema: { type: "object", properties: { filter: { type: "string" } } } },
];
const selected = ref("");
</script>

<template>
  <div data-slot="example-tool-list" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
    <ToolList :tools="tools" :calls="{ read_file: 3, run_tests: 1 }" @select="selected = $event.tool.name" />
    <p data-slot="example-tool-list-selected" role="status">{{ selected ? `Selected: ${selected}` : "No tool selected." }}</p>
  </div>
</template>
