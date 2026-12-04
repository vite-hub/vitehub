<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreDiff } from "./renderers.ts";
import type { MultiFileDiffProps } from "./types.ts";
import type { PropType } from "vue";

defineOptions({ name: "MultiFileDiff" });
const props = defineProps({
  oldFile: { type: [Object, null] as PropType<MultiFileDiffProps["oldFile"]>, required: true },
  newFile: { type: [Object, null] as PropType<MultiFileDiffProps["newFile"]>, required: true },
  lineAnnotations: Array as PropType<MultiFileDiffProps["lineAnnotations"]>,
  options: Object as PropType<MultiFileDiffProps["options"]>,
  scrollToSelectedLines: Boolean,
  selectedLines: Object as PropType<MultiFileDiffProps["selectedLines"]>,
});
</script>

<template>
  <PierreDiff v-bind="props" data-slot="multi-file-diff" />
</template>
