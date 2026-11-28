<script setup lang="ts">
import "../core/vitehub.css";
import "./progress.css";
import { createProgress, type Progress as ProgressController } from "@vite-hub/ui/motion";
import { computed, onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import type { ProgressProps } from "./types.ts";

// The progress of work that runs, such as an upload, a deploy, or a sync, with the progress helper of
// `@vite-hub/ui/motion` (docs/design/motion.md, "Work runs"). The helper draws the bar into the root.
const { value, done = false, label } = defineProps<ProgressProps>();
const root = useTemplateRef<HTMLElement>("root");
let progress: ProgressController | undefined;
function apply() {
  if (!progress) return;
  if (done) progress.done();
  else if (value === undefined) progress.reset();
  else progress.set(value);
}
onMounted(() => {
  if (!root.value) return;
  progress = createProgress(root.value);
  apply();
});
watch(() => [value, done], apply);
onBeforeUnmount(() => progress?.destroy());
const now = computed(() => (done ? 100 : typeof value === "number" ? Math.round(Math.max(0, Math.min(1, value)) * 100) : undefined));
</script>

<template>
  <div ref="root" data-slot="progress" role="progressbar" :aria-label="label" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="now" />
</template>
