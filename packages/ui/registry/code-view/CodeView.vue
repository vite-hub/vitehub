<script setup lang="ts">
import "../core/vitehub.css";
import "./code-view.css";
import { PierreCodeView } from "./renderers.ts";
import type { CodeViewProps } from "./types.ts";

defineOptions({ name: "CodeView" });
const props = defineProps<CodeViewProps>();
</script>

<template>
  <PierreCodeView v-bind="props" data-slot="code-view" />
</template>
