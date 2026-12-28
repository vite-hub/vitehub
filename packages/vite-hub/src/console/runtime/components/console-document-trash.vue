<script setup lang="ts">
import { onMounted, ref, shallowRef, watch } from "vue";

import { consoleErrorMessage } from "../client/documents";
import ConsoleActionButton from "./console-action-button.vue";
import ConsoleAlert from "./console-alert.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSection from "./console-section.vue";
import ConsoleState from "./console-state.vue";

import type { ConsoleDocumentsClient, ConsoleDocumentTrashEntry } from "../client/documents";
import type { ConsoleDocumentCollection } from "../definitions";

const props = defineProps<{
  client: ConsoleDocumentsClient;
  collections: readonly ConsoleDocumentCollection[];
  label: string;
}>();

const emit = defineEmits<{ changed: [] }>();

const entries = shallowRef<readonly ConsoleDocumentTrashEntry[]>();
const error = ref<unknown>();
const failure = ref("");
const busy = ref("");

const keyOf = (entry: ConsoleDocumentTrashEntry) => `${entry.collection}/${entry.id}/${entry.locale ?? ""}`;
const canPublish = (entry: ConsoleDocumentTrashEntry) => props.collections.find(collection => collection.name === entry.collection)?.access.publish === true;

async function load(): Promise<void> {
  error.value = undefined;
  try {
    entries.value = await props.client.trash();
  }
  catch (loadError) {
    error.value = loadError;
  }
}

async function run(entry: ConsoleDocumentTrashEntry, work: () => Promise<unknown>): Promise<void> {
  busy.value = keyOf(entry);
  failure.value = "";
  try {
    await work();
    emit("changed");
    await load();
  }
  catch (actionError) {
    failure.value = consoleErrorMessage(actionError);
  }
  finally {
    busy.value = "";
  }
}

const restore = (entry: ConsoleDocumentTrashEntry) => run(entry, () => props.client.restoreFromTrash(entry.collection, entry.id, entry.locale));
const purge = (entry: ConsoleDocumentTrashEntry) => run(entry, () => props.client.purge(entry.collection, entry.id));

onMounted(load);
watch(() => props.client, load);
</script>

<template>
  <ConsolePageHeader :title="label" />

  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <ConsoleState v-if="error" class="py-6" :error="error" title="Couldn't load the trash" :retry="load" />
    <ConsoleState
      v-else-if="entries && !entries.length"
      icon="i-lucide-trash-2"
      title="The trash is empty"
      description="A document that you delete from the draft shows here until you restore it or delete it for good."
    />
    <div v-else class="vitehub-console-page grid gap-2">
      <p class="sr-only" role="status">{{ entries ? "" : "Loading the trash…" }}</p>
      <ConsoleAlert v-if="failure" color="error" icon="i-lucide-circle-alert" title="The action failed" :description="failure" />
      <div v-if="!entries" class="grid gap-px">
        <div v-for="index in 2" :key="index" data-slot="skeleton" aria-hidden="true" class="h-14" />
      </div>
      <ConsoleSection v-else title="Deleted documents" :count="entries.length" description="A published document stays on the site until you publish its deletion.">
        <ul class="grid gap-px">
          <li v-for="entry in entries" :key="keyOf(entry)" class="flex items-center gap-3 py-2">
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm">{{ entry.collection }}/{{ entry.id }}<template v-if="entry.locale"> ({{ entry.locale }})</template></span>
              <span class="block text-xs text-dimmed">
                Deleted <ConsoleRelativeTime :value="entry.removedAt" /><template v-if="entry.author"> by {{ entry.author }}</template>, {{ entry.published ? "still on the site" : "never published" }}
              </span>
            </span>
            <ConsoleActionButton :action="{ label: 'Restore', icon: 'i-lucide-undo-2', variant: 'outline', color: 'neutral', size: 'xs', disabled: busy === keyOf(entry), onClick: () => restore(entry) }" />
            <ConsoleActionButton v-if="canPublish(entry)" :action="{ label: entry.locale ? 'Delete all locales forever' : 'Delete forever', icon: 'i-lucide-trash-2', variant: 'ghost', color: 'error', size: 'xs', disabled: busy === keyOf(entry), onClick: () => purge(entry) }" />
          </li>
        </ul>
      </ConsoleSection>
    </div>
  </div>
</template>
