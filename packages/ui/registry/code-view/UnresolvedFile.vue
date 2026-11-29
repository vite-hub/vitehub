<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreUnresolvedFile } from "./renderers.ts";
import type { UnresolvedFileProps } from "./types.ts";

defineOptions({ name: "UnresolvedFile" });
const props = defineProps<UnresolvedFileProps>();
</script>

<template>
  <PierreUnresolvedFile v-bind="props" data-slot="unresolved-file" />
</template>
