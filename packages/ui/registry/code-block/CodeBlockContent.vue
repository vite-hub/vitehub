<script setup lang="ts">
import { Fragment, h, Text, type VNode } from "vue";
import CodeBlockLine from "./CodeBlockLine.vue";
import type { CodeBlockContentProps, CodeBlockContentSlots } from "./types.ts";

defineOptions({ name: "CodeBlockContent" });
const { lineNumbers = false, startLine = 1, wrap = false } = defineProps<CodeBlockContentProps>();
defineSlots<CodeBlockContentSlots>();

function textOf(nodes: VNode[]): string | undefined {
  let text = "";
  for (const node of nodes) {
    if (node.type === Text) text += String(node.children ?? "");
    else if (node.type === Fragment && Array.isArray(node.children)) {
      const inner = textOf(node.children.filter((child): child is VNode => typeof child === "object" && child !== null && !Array.isArray(child)));
      if (inner === undefined) return undefined;
      text += inner;
    }
    else return undefined;
  }
  return text;
}

function Lines({ nodes }: { nodes: VNode[] }) {
  const text = lineNumbers ? textOf(nodes) : undefined;
  if (text === undefined) return nodes;
  return text.replace(/\n$/, "").split("\n").map((line) => h(CodeBlockLine, null, () => line));
}
</script>

<template>
  <pre data-slot="code-block-content" data-focus-inset :data-numbered="lineNumbers ? '' : undefined" :data-wrap="wrap ? '' : undefined" dir="ltr" :style="{ counterReset: `line ${startLine - 1}` }" tabindex="0"><code data-slot="code-block-code"><Lines :nodes="$slots.default?.() ?? []" /></code></pre>
</template>
