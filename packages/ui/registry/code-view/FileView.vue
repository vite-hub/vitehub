<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreFile } from "./renderers.ts";
import type { FileViewProps } from "./types.ts";
import type { PropType } from "vue";

defineOptions({ name: "FileView" });
const props = defineProps({
  file: { type: Object as PropType<FileViewProps["file"]>, required: true },
  lineAnnotations: Array as PropType<FileViewProps["lineAnnotations"]>,
  options: Object as PropType<FileViewProps["options"]>,
  scrollToSelectedLines: Boolean,
  selectedLines: Object as PropType<FileViewProps["selectedLines"]>,
});
</script>

<template>
  <PierreFile v-bind="props" data-slot="file-view" />
</template>
