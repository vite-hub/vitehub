<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreDiff } from "./renderers.ts";
import type { PatchDiffProps } from "./types.ts";
import type { PropType } from "vue";

defineOptions({ name: "PatchDiff" });
const props = defineProps({
  patch: { type: String, required: true },
  lineAnnotations: Array as PropType<PatchDiffProps["lineAnnotations"]>,
  options: Object as PropType<PatchDiffProps["options"]>,
  scrollToSelectedLines: Boolean,
  selectedLines: Object as PropType<PatchDiffProps["selectedLines"]>,
});
</script>

<template>
  <PierreDiff v-bind="props" data-slot="patch-diff" />
</template>
