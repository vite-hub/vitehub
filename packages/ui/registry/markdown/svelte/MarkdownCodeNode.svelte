<script lang="ts">
  import type { MarkdownNode } from "@vite-hub/ui/markdown/core";
  import MarkdownCodeNode from "./MarkdownCodeNode.svelte";

  let { node }: { node: MarkdownNode } = $props();
</script>

{#if typeof node === "string"}{node}{:else if Array.isArray(node) && typeof node[0] === "string"}<svelte:element this={node[0]} {...node[1]}>{#each node.slice(2) as child, index (index)}<MarkdownCodeNode node={child as MarkdownNode} />{/each}</svelte:element>{/if}
