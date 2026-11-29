<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreDiff } from "./renderers.ts";
import type { MultiFileDiffProps } from "./types.ts";

defineOptions({ name: "MultiFileDiff" });
const props = defineProps<MultiFileDiffProps>();
</script>

<template>
  <PierreDiff v-bind="props" data-slot="multi-file-diff" />
</template>
