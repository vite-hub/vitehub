<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed } from "vue";

import { describeConsoleSchemaFields } from "../client/schema-form";
import Icon from "./console-icon.vue";
import ConsolePopover from "./console-popover.vue";

import type { ConsoleSchemaField, ConsoleSchemaFieldKind } from "../client/schema-form";
import type { ConsoleDocumentCollection } from "../definitions";

const props = defineProps<{ collection: Pick<ConsoleDocumentCollection, "format" | "label" | "path" | "schema" | "sort" | "titleField"> }>();

const icons: Record<ConsoleSchemaFieldKind, string> = {
  blob: "i-lucide-image",
  boolean: "i-lucide-square-check",
  date: "i-lucide-calendar",
  "date-time": "i-lucide-calendar-clock",
  enum: "i-lucide-circle-chevron-down",
  integer: "i-lucide-hash",
  json: "i-lucide-braces",
  list: "i-lucide-list",
  number: "i-lucide-hash",
  object: "i-lucide-list-tree",
  string: "i-lucide-type",
  "string-list": "i-lucide-tags",
  text: "i-lucide-align-left",
};
const types: Record<ConsoleSchemaFieldKind, string> = {
  blob: "File",
  boolean: "Yes or no",
  date: "Date",
  "date-time": "Date and time",
  enum: "Choice",
  integer: "Whole number",
  json: "JSON",
  list: "List",
  number: "Number",
  object: "Group",
  string: "Text",
  "string-list": "Tags",
  text: "Long text",
};

function isImage(field: ConsoleSchemaField): boolean {
  const blob = field.schema["x-vitehub-blob"];
  return field.image !== undefined || (blob instanceof Object && Reflect.get(blob, "kind") === "image");
}

const rows = computed(() => describeConsoleSchemaFields(props.collection.schema).map(field => ({
  icon: field.kind === "blob" && !isImage(field) ? "i-lucide-paperclip" : isImage(field) ? "i-lucide-image" : icons[field.kind],
  label: field.label,
  name: field.name,
  optional: !field.required,
  type: isImage(field) ? "Image" : types[field.kind],
})));
</script>

<template>
  <ConsolePopover align="end" content-class="flex max-h-(--available-height) max-w-(--available-width) flex-col overflow-hidden">
    <Button data-variant="ghost" data-size="sm" :aria-label="`Fields of ${collection.label}`">
      <Icon name="i-lucide-list-tree" data-slot="leadingIcon" />
      <span data-slot="label">Fields</span>
    </Button>
    <template #content>
      <div class="grid min-h-0 w-80 max-w-full gap-3 overflow-y-auto overscroll-contain p-3" role="region" :aria-label="`Fields of ${collection.label}`" tabindex="0">
        <ul v-if="rows.length" class="grid gap-1" :aria-label="`Fields of ${collection.label}`">
          <li v-for="row in rows" :key="row.name" class="flex min-w-0 items-center gap-2 text-sm">
            <Icon :name="row.icon" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
            <span class="grid min-w-0 flex-1">
              <span class="wrap-anywhere text-highlighted">{{ row.label }}</span>
              <span class="font-mono text-xs wrap-anywhere text-dimmed">{{ row.name }}</span>
            </span>
            <span class="shrink-0 text-xs text-muted">{{ row.type }}<template v-if="row.optional">, optional</template></span>
          </li>
        </ul>
        <p v-else class="text-sm text-muted">This collection has no fields.</p>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-default pt-3 text-xs">
          <dt class="text-dimmed">Title field</dt>
          <dd class="font-mono wrap-anywhere text-highlighted">{{ collection.titleField ?? "None, the id names a document" }}</dd>
          <template v-if="collection.sort">
            <dt class="text-dimmed">Sorted by</dt>
            <dd class="font-mono wrap-anywhere text-highlighted">{{ collection.sort.field }} {{ collection.sort.direction }}</dd>
          </template>
          <dt class="text-dimmed">Path</dt>
          <dd class="font-mono wrap-anywhere text-highlighted">{{ collection.path }}</dd>
          <dt class="text-dimmed">Format</dt>
          <dd class="font-mono text-highlighted">{{ collection.format ?? "markdown" }}</dd>
        </dl>
        <p class="text-xs text-muted">Defined in code. Change the <code class="font-mono">fields</code> of this collection to change this form.</p>
      </div>
    </template>
  </ConsolePopover>
</template>
