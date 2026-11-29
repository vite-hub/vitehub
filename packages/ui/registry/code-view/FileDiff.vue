<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreDiff } from "./renderers.ts";
import type { FileDiffProps } from "./types.ts";
import type { PropType } from "vue";

defineOptions({ name: "FileDiff" });
const props = defineProps({
  fileDiff: { type: Object as PropType<FileDiffProps["fileDiff"]>, required: true },
  lineAnnotations: Array as PropType<FileDiffProps["lineAnnotations"]>,
  options: Object as PropType<FileDiffProps["options"]>,
  scrollToSelectedLines: Boolean,
  selectedLines: Object as PropType<FileDiffProps["selectedLines"]>,
});
</script>

<template>
  <PierreDiff v-bind="props" data-slot="file-diff" />
</template>
