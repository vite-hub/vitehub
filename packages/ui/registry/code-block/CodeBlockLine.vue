<script setup lang="ts">
import { Text, type VNode } from "vue";
import type { CodeBlockLineProps, CodeBlockLineSlots } from "./types.ts";

defineOptions({ name: "CodeBlockLine" });
const { kind } = defineProps<CodeBlockLineProps>();
defineSlots<CodeBlockLineSlots>();

function isEmptyText(node: VNode): boolean {
  return (node.type === Text || typeof node.type === "string") && String(node.children ?? "") === "";
}

function Content({ nodes }: { nodes: VNode[] | undefined }) {
  return !nodes || nodes.every(isEmptyText) ? "\n" : nodes;
}
</script>

<template>
  <span data-slot="code-block-line" :data-kind="kind"><span data-slot="code-block-line-content"><Content :nodes="$slots.default?.()" /></span></span>
</template>
