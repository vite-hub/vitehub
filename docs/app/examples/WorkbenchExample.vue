<script setup lang="ts">
import { Icon, Workbench } from "@vite-hub/ui";
import type { WorkbenchSurface } from "@vite-hub/ui";
import { h } from "vue";

const icon = (name: string) => () => h(Icon, { name });
const surfaces: WorkbenchSurface[] = [
  { id: "preview", label: "Preview", icon: icon("i-lucide-eye"), pinned: true },
  { id: "outline", label: "Outline", icon: icon("i-lucide-list-tree"), shortcut: "o" },
  { id: "history", label: "History", icon: icon("i-lucide-history"), shortcut: "h" },
];
</script>

<template>
  <Workbench :surfaces="surfaces" default-panel-open :default-width="360" floating-toggle panel-label="Document panel" class="h-[24rem]">
    <article class="h-full overflow-auto p-6">
      <h3 class="text-lg font-semibold">Welcome to the blog</h3>
      <p class="mt-2 text-sm text-muted">The page stays here and gets narrower while the panel is open. Drag the edge of the panel to resize it, or open another tab with the + button.</p>
    </article>
    <template #surface-preview>
      <p class="p-4 text-sm text-muted">The page as readers see it.</p>
    </template>
    <template #surface-outline>
      <ol class="p-4 text-sm text-muted">
        <li>Welcome to the blog</li>
        <li>What comes next</li>
      </ol>
    </template>
    <template #surface-history>
      <p class="p-4 text-sm text-muted">Ada published this page 2 hours ago.</p>
    </template>
  </Workbench>
</template>
