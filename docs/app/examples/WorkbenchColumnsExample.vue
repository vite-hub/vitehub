<script setup lang="ts">
import { Icon, Workbench } from "@vite-hub/ui";
import type { WorkbenchSurface } from "@vite-hub/ui";
import { h, onMounted, useTemplateRef } from "vue";

const icon = (name: string) => () => h(Icon, { name });
const surfaces: WorkbenchSurface[] = [
  { id: "summary", label: "Summary", icon: icon("i-lucide-file-text"), mainOnly: true },
  { id: "changes", label: "Changes", icon: icon("i-lucide-git-compare") },
  { id: "preview", label: "Preview", icon: icon("i-lucide-eye") },
  { id: "checks", label: "Checks", icon: icon("i-lucide-list-checks") },
];

const workbench = useTemplateRef("workbench");
onMounted(() => workbench.value?.putSurface("changes", { kind: "split" }));
</script>

<template>
  <Workbench ref="workbench" :surfaces="surfaces" home="summary" default-surface="checks" default-panel-open :default-width="280" :min-width="220" :main-min-width="320" panel-label="Review panel" class="h-[24rem]">
    <template #surface-summary>
      <article class="h-full overflow-auto p-6">
        <h3 class="text-lg font-semibold">Add a footer to the home page</h3>
        <p class="mt-2 text-sm text-muted">Summary is the home tab. Drag a tab to another tab strip, to the side of a column, or to the panel. The + button of a column opens Preview, and the menu beside it moves a tab from the keyboard.</p>
      </article>
    </template>
    <template #surface-changes>
      <pre class="h-full overflow-auto p-4 text-sm text-muted">+ &lt;footer&gt;© Ada Lovelace&lt;/footer&gt;</pre>
    </template>
    <template #surface-preview>
      <p class="p-4 text-sm text-muted">The page as readers see it.</p>
    </template>
    <template #surface-checks>
      <p class="p-4 text-sm text-muted">3 checks passed.</p>
    </template>
  </Workbench>
</template>
