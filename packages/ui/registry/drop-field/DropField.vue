<script setup lang="ts">
import "../core/vitehub.css";
import "./drop-field.css";
import { createDropField, type DropField } from "@vite-hub/ui/motion";
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import type { DropFieldEmits, DropFieldProps, DropFieldSlots } from "./types.ts";

// A place to drop files, with the drop field of `@vite-hub/ui/motion` (docs/design/motion.md, "Files are dragged in"):
// a grid of dots that leans toward the dragged file. It is a label around a native file input, so a click and the
// keyboard open the file picker as before.
const {
  accept,
  multiple = false,
  disabled = false,
  label = "Drop files to upload",
  description = "or click to browse",
} = defineProps<DropFieldProps>();
const emit = defineEmits<DropFieldEmits>();
defineSlots<DropFieldSlots>();

const root = useTemplateRef<HTMLElement>("root");
const over = ref(false);
let field: DropField | undefined;
const watcher = typeof MutationObserver === "function" ? new MutationObserver(() => (over.value = root.value?.dataset.over !== undefined)) : undefined;
onMounted(() => {
  if (!root.value) return;
  field = createDropField(root.value, {
    accepts: event => !disabled && [...event.dataTransfer?.types ?? []].includes("Files"),
    onFiles: (files) => {
      if (files.length) emit("select", { files: multiple ? files : files.slice(0, 1) });
    },
  });
  watcher?.observe(root.value, { attributeFilter: ["data-over"] });
});
onBeforeUnmount(() => {
  watcher?.disconnect();
  field?.destroy();
});
function pick(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const files = [...input.files ?? []];
  input.value = "";
  if (files.length) emit("select", { files });
}
</script>

<template>
  <label ref="root" data-slot="drop-field" data-focus-ring="" :data-disabled="disabled ? '' : undefined">
    <input data-slot="drop-field-input" type="file" :accept="accept" :multiple="multiple" :disabled="disabled" @change="pick">
    <slot :over="over">
      <span data-slot="drop-field-label">{{ over ? "Release to upload" : label }}</span>
      <span v-if="description" data-slot="drop-field-description">{{ description }}</span>
    </slot>
  </label>
</template>
