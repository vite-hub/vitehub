<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreFile } from "./renderers.ts";
import type { FileViewProps } from "./types.ts";

defineOptions({ name: "FileView" });
const props = defineProps<FileViewProps>();
</script>

<template>
  <PierreFile v-bind="props" data-slot="file-view" />
</template>
