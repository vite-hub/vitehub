<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Status } from "@vite-hub/ui";
import { computed, ref } from "vue";

import { consoleErrorMessage, consoleRevisionLabel as label, consoleRevisionTone as tone, groupConsoleRevisionRuns } from "../client/documents";
import { consoleInitials, dayLabel } from "../client/format";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";

import type { ConsoleDocumentRevision, ConsoleRevisionRun } from "../client/documents";
import ConsoleAvatar from "./console-avatar.vue";
import ConsoleAlert from "./console-alert.vue";

/**
 * The versions of one document, newest first, under day labels. Consecutive saves by one person show as one row, such
 * as `Saved · 12 edits`, since the editor saves after each pause in typing; the row expands to every save.
 */
const props = defineProps<{
  cursor?: string;
  error?: unknown;
  loadedAt: number;
  loading?: boolean;
  revisions: readonly ConsoleDocumentRevision[];
  /** The revision open in the comparison, highlighted in the list. */
  selected?: string;
}>();

const emit = defineEmits<{ more: [], open: [revision: ConsoleDocumentRevision] }>();

const expanded = ref(new Set<string>());

const days = computed(() => {
  const groups: Array<{ label: string, runs: ConsoleRevisionRun[] }> = [];
  for (const run of groupConsoleRevisionRuns(props.revisions)) {
    const day = dayLabel(run.revisions[0]!.createdAt, props.loadedAt) ?? "Unknown date";
    const last = groups.at(-1);
    if (last?.label === day) last.runs.push(run);
    else groups.push({ label: day, runs: [run] });
  }
  return groups;
});

function key(revision: ConsoleDocumentRevision): string {
  return `${revision.ref}:${revision.id}`;
}

function toggle(run: ConsoleRevisionRun): void {
  const id = key(run.revisions[0]!);
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expanded.value = next;
}


</script>

<template>
  <div class="grid gap-4">
    <p class="sr-only" role="status">{{ !error && loading && !revisions.length ? 'Loading revision history…' : '' }}</p>
    <ConsoleAlert v-if="error" color="error" title="Couldn't load history" :description="consoleErrorMessage(error)" />
    <div v-else-if="loading && !revisions.length" class="grid gap-1">
      <div v-for="index in 4" :key="index" data-slot="skeleton" aria-hidden="true" class="h-10" />
    </div>
    <ConsoleEmpty v-else-if="!revisions.length" variant="naked" size="sm" icon="i-lucide-history" title="No versions yet" description="Saves and publishes show here." />
    <template v-else>
      <section v-for="day in days" :key="day.label" :aria-label="day.label">
        <h3 class="px-2 pb-1 text-xs font-medium text-muted">{{ day.label }}</h3>
        <ol class="grid">
          <li v-for="run in day.runs" :key="key(run.revisions[0]!)">
            <div class="group flex items-center rounded-md hover:bg-elevated" :class="{ 'bg-elevated': selected === run.revisions[0]!.id }">
              <!-- A row with a status, an author, and a time. It stays a plain button: the row around it draws the hover. -->
              <button
                type="button"
                class="grid min-h-10 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-1.5 text-left"
                @click="emit('open', run.revisions[0]!)"
              >
                <span class="grid min-w-0 gap-0.5">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <Status :label="label(run.revisions[0]!)" :tone="tone(run.revisions[0]!)" class="text-[13px] text-highlighted" />
                    <span v-if="run.revisions.length > 1" class="shrink-0 text-xs text-muted tabular-nums">· {{ run.revisions.length }} edits</span>
                  </span>
                  <span v-if="run.revisions[0]!.author" class="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                    <ConsoleAvatar :text="consoleInitials(run.revisions[0]!.author)" :alt="run.revisions[0]!.author" size="3xs" class="shrink-0" />
                    <span class="truncate">{{ run.revisions[0]!.author }}</span>
                  </span>
                </span>
                <span class="text-xs text-muted"><ConsoleRelativeTime :value="run.revisions[0]!.createdAt" /></span>
              </button>
              <Button
                v-if="run.revisions.length > 1"
                class="me-1"
                :aria-label="expanded.has(key(run.revisions[0]!)) ? 'Hide each save' : `Show each of ${run.revisions.length} saves`"
                :aria-expanded="expanded.has(key(run.revisions[0]!))"
                data-variant="ghost"
                data-size="xs"
                data-square
                @click="toggle(run)"
              >
                <Icon :name="expanded.has(key(run.revisions[0]!)) ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" data-slot="leadingIcon" />
              </Button>
            </div>
            <ol v-if="expanded.has(key(run.revisions[0]!))" class="ms-4 grid border-s border-default ps-2">
              <li v-for="revision in run.revisions" :key="key(revision)">
                <Button
                  :class="{ 'bg-elevated text-highlighted': selected === revision.id }"
                  class="w-full justify-between"
                  :aria-current="selected === revision.id ? 'true' : undefined"
                  data-variant="ghost"
                  data-size="xs"
                  @click="emit('open', revision)"
                >
                  <span class="font-mono">{{ revision.id.slice(0, 7) }}</span>
                  <ConsoleRelativeTime :value="revision.createdAt" />
                </Button>
              </li>
            </ol>
          </li>
        </ol>
      </section>
    </template>
    <Button v-if="cursor" class="justify-self-start" data-variant="outline" data-size="xs" :disabled="loading" :aria-busy="loading || undefined" @click="emit('more')"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Older versions</span></Button>
  </div>
</template>
