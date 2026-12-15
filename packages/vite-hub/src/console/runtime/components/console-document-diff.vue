<script setup lang="ts">
import { computed, defineAsyncComponent } from "vue";

import { consoleDocumentText } from "../client/documents";
import ConsoleEmpty from "./console-empty.vue";

import type { ConsoleDocumentFormat } from "../client/documents";

const MultiFileDiff = defineAsyncComponent(() => import("./console-lazy-views").then(module => module.MultiFileDiff));

type Version = string | { body: string, data: Record<string, unknown> } | null;

const props = defineProps<{
  after: Version;
  before: Version;
  format?: ConsoleDocumentFormat;
  name: string;
}>();

function render(version: Version): string {
  if (version === null) return "";
  if (!(version instanceof Object)) return version;
  const data = Object.fromEntries(Object.entries(version.data).sort(([left], [right]) => left.localeCompare(right)));
  return consoleDocumentText({ body: version.body, data }, props.format);
}

const oldFile = computed(() => ({ contents: render(props.before), name: props.name }));
const newFile = computed(() => ({ contents: render(props.after), name: props.name }));
const same = computed(() => oldFile.value.contents === newFile.value.contents);
</script>

<template>
  <ConsoleEmpty v-if="same" size="sm" icon="i-lucide-equal" title="No changes" description="Both versions are the same." />
  <MultiFileDiff
    v-else
    class="overflow-hidden rounded-lg border border-default text-xs tabular-nums"
    :old-file="oldFile"
    :new-file="newFile"
    :options="{ diffStyle: 'unified', disableFileHeader: true, overflow: 'wrap' }"
  />
</template>
