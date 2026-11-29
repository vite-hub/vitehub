<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreDiff } from "./renderers.ts";
import type { PatchDiffProps } from "./types.ts";

defineOptions({ name: "PatchDiff" });
const props = defineProps<PatchDiffProps>();
</script>

<template>
  <PierreDiff v-bind="props" data-slot="patch-diff" />
</template>
