<script setup lang="ts">
import type { FileContents } from "@vite-hub/ui";

const start = "<".repeat(7);
const separator = "=".repeat(7);
const end = ">".repeat(7);
const file: FileContents = {
  name: "src/status.ts",
  contents: `${start} current
export const status = 'running'
${separator}
export const status = 'completed'
${end} incoming
`,
};
</script>

<template>
  <UnresolvedFile :file="file" />
</template>
