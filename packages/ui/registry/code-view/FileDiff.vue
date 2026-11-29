<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreDiff } from "./renderers.ts";
import type { FileDiffProps } from "./types.ts";

defineOptions({ name: "FileDiff" });
const props = defineProps<FileDiffProps>();
</script>

<template>
  <PierreDiff v-bind="props" data-slot="file-diff" />
</template>
