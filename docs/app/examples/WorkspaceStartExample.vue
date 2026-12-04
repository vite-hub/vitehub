<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { ref } from "vue";
import { WorkspaceBar, WorkspaceStart, type WorkspaceExample } from "@vite-hub/ui/workspace";

const examples: WorkspaceExample[] = [
  { id: "vue", label: "Vue", description: "A greeting in two languages.", files: { "app.vue": "", "package.json": "" } },
  { id: "react", label: "React", description: "The same app, written in JSX.", files: { "app.tsx": "", "package.json": "" } },
  { id: "empty", label: "Empty", description: "A package.json and an index page.", files: { "package.json": "" } },
];
const picked = ref<string>();
</script>

<template>
  <div class="relative h-96 overflow-hidden rounded-md border border-default">
    <WorkspaceBar />
    <WorkspaceStart v-if="!picked" :examples @pick="picked = $event" />
    <div v-else class="flex items-center gap-3 p-4 text-sm text-muted">
      The {{ picked }} example is open.
      <Button data-variant="outline" data-size="sm" @click="picked = undefined">Show the start screen</Button>
    </div>
  </div>
</template>
