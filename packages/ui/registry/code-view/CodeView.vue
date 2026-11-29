<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreCodeView } from "./renderers.ts";
import type { CodeViewProps } from "./types.ts";
import type { PropType } from "vue";

defineOptions({ name: "CodeView" });
const props = defineProps({
  items: { type: Array as PropType<CodeViewProps["items"]>, required: true },
  options: Object as PropType<CodeViewProps["options"]>,
  scrollToSelectedLines: Boolean,
  selectedLines: Object as PropType<CodeViewProps["selectedLines"]>,
});
</script>

<template>
  <PierreCodeView v-bind="props" data-slot="code-view" />
</template>
