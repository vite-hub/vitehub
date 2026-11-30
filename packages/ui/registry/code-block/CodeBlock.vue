<script setup lang="ts">
import "../core/vitehub.css";
import "./code-block.css";
import type { CodeBlockProps, CodeBlockSlots } from "./types.ts";

defineOptions({ name: "CodeBlock" });
const { size = "md", tone = "neutral" } = defineProps<CodeBlockProps>();
defineSlots<CodeBlockSlots>();
</script>

<template>
  <div data-slot="code-block" :data-size="size" :data-tone="tone"><slot /></div>
</template>
