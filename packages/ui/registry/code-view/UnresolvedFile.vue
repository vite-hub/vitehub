<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreUnresolvedFile } from "./renderers.ts";
import type { UnresolvedFileProps } from "./types.ts";
import type { PropType } from "vue";

defineOptions({ name: "UnresolvedFile" });
const props = defineProps({
  file: { type: Object as PropType<UnresolvedFileProps["file"]>, required: true },
  lineAnnotations: Array as PropType<UnresolvedFileProps["lineAnnotations"]>,
  options: Object as PropType<UnresolvedFileProps["options"]>,
  scrollToSelectedLines: Boolean,
  selectedLines: Object as PropType<UnresolvedFileProps["selectedLines"]>,
});
</script>

<template>
  <PierreUnresolvedFile v-bind="props" data-slot="unresolved-file" />
</template>
