<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { MotionList, Progress } from "@vite-hub/ui";
import { computed } from "vue";

import { consoleBytes } from "../client/format";

import type { ConsoleMediaUploadEntry, ConsoleMediaUploads } from "../client/media-uploads";
import Icon from "./console-icon.vue";

/**
 * The upload queue: one row per file with its progress, then a check, a duplicate note, or the reason it failed with a
 * retry. It sits in the corner of the library and folds away once everything is done and dismissed.
 */
const props = defineProps<{ uploads: ConsoleMediaUploads }>();

const entries = computed(() => props.uploads.entries.value);
const done = computed(() => entries.value.filter(entry => entry.state === "done").length);
const failed = computed(() => entries.value.filter(entry => entry.state === "failed").length);
function barValue(entry: ConsoleMediaUploadEntry): number | null | undefined {
  if (entry.state === "queued") return undefined;
  if (entry.state === "uploading") return entry.progress >= 1 ? null : entry.progress;
  return 1;
}
const title = computed(() => {
  const pending = props.uploads.pending.value;
  if (pending) return `Uploading ${pending} ${pending === 1 ? "file" : "files"}`;
  if (failed.value) return `${failed.value} ${failed.value === 1 ? "upload" : "uploads"} failed`;
  return `${done.value} ${done.value === 1 ? "file" : "files"} uploaded`;
});
</script>

<template>
  <section v-if="entries.length" class="vitehub-media-uploads" aria-label="Uploads">
    <header class="flex h-10 items-center gap-2 border-b border-default ps-3 pe-1.5">
      <p class="min-w-0 flex-1 truncate text-[13px] font-medium text-highlighted" aria-live="polite">{{ title }}</p>
      <Button v-if="!uploads.pending.value" aria-label="Close uploads" data-variant="ghost" data-size="xs" data-square @click="uploads.clear()"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
    </header>
    <MotionList class="max-h-64 overflow-y-auto py-1">
      <template #render="{ props, children }">
        <ul v-bind="props"><component :is="children" /></ul>
      </template>
      <li v-for="entry in entries" :key="entry.id" class="grid gap-1 px-3 py-1.5">
        <div class="flex min-w-0 items-center gap-2">
          <Icon
            :name="entry.state === 'done' ? 'i-lucide-file' : entry.state === 'failed' ? 'i-lucide-circle-alert' : 'i-lucide-loader-circle'"
            class="size-3.5 shrink-0"
            :class="entry.state === 'failed' ? 'text-error' : entry.state === 'done' ? 'text-muted' : 'animate-spin text-dimmed'"
            aria-hidden="true"
          />
          <span class="min-w-0 flex-1 truncate text-xs text-highlighted" :title="entry.file.name">{{ entry.file.name }}</span>
          <span v-if="entry.state === 'uploading' || entry.state === 'queued'" class="shrink-0 text-xs text-dimmed tabular-nums">
            {{ entry.state === "queued" ? "Waiting" : entry.progress >= 1 ? "Processing…" : `${Math.round(entry.progress * 100)}%` }}
          </span>
          <span v-else-if="entry.state === 'done'" class="shrink-0 text-xs text-dimmed tabular-nums">{{ consoleBytes(entry.file.size) }}</span>
          <template v-else>
            <Button data-variant="ghost" data-size="xs" @click="uploads.retry(entry.id)"><span data-slot="label">Retry</span></Button>
            <Button :aria-label="`Dismiss ${entry.file.name}`" data-variant="ghost" data-size="xs" data-square @click="uploads.dismiss(entry.id)"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
          </template>
        </div>
        <Progress v-if="entry.state !== 'failed'" :value="barValue(entry)" :done="entry.state === 'done'" :label="`Upload ${entry.file.name}`" />
        <p v-if="entry.state === 'failed'" class="ps-5.5 text-xs text-error">{{ entry.error }}</p>
        <p v-else-if="entry.result?.duplicate" class="ps-5.5 text-xs text-muted">Already in the library as <span class="font-mono">{{ entry.result.file.pathname }}</span></p>
      </li>
    </MotionList>
  </section>
</template>

<style>
/* A floating panel: the theme's floating surface, 12px radius, and layered shadow. */
.vitehub-media-uploads {
  backdrop-filter: blur(12px);
  background: var(--vh-floating);
  border-radius: calc(var(--radius) * 3);
  bottom: 1rem;
  box-shadow: var(--vh-shadow-floating);
  overflow: hidden;
  position: absolute;
  right: 1rem;
  width: min(20rem, calc(100% - 2rem));
  z-index: 20;
}
</style>
