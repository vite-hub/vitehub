<script module lang="ts">
  import type { MarkdownNode } from "@vite-hub/ui/markdown/core";

  export interface MarkdownCodeBlockProps {
    language?: string;
    filename?: string;
    numbers?: number | string;
    wrap?: boolean;
    frame?: string;
    __node?: MarkdownNode;
  }
</script>

<script lang="ts">
  import { markdownCodeView } from "@vite-hub/ui/markdown/core";
  import type { MarkdownCodeView } from "@vite-hub/ui/markdown/core";
  import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "../../code-block/svelte/index.ts";
  import MarkdownCodeNode from "./MarkdownCodeNode.svelte";

  let { language, filename, numbers, wrap = false, frame, __node: node }: MarkdownCodeBlockProps = $props();

  const view = $derived(markdownCodeView(Array.isArray(node) ? (node.slice(2) as MarkdownNode[]) : []));
  const title = $derived(filename || (frame === "terminal" ? "" : language) || "");
</script>

{#snippet copy()}
  <CodeBlockCopyButton value={() => view.copied} copyLabel="Copy code" />
{/snippet}

{#snippet lines(items: MarkdownCodeView["items"])}
  {#each items as item, index (index)}
    {#if item.type === "line"}
      {#if item.nodes.some(part => part !== "")}
        <CodeBlockLine kind={item.kind} data-line={item.line}>{#each item.nodes as part, at (at)}<MarkdownCodeNode node={part} />{/each}</CodeBlockLine>
      {:else}
        <CodeBlockLine kind={item.kind} data-line={item.line} />
      {/if}
    {:else if item.type === "fold"}
      <details {...item.props}>{@render lines(item.items)}</details>
    {:else}
      <MarkdownCodeNode node={item.node} />
    {/if}
  {/each}
{/snippet}

<CodeBlock data-language={language || undefined}>
  {#if title}
    <CodeBlockHeader>
      <CodeBlockTitle>{title}</CodeBlockTitle>
      <CodeBlockActions>{@render copy()}</CodeBlockActions>
    </CodeBlockHeader>
  {:else}
    <CodeBlockActions>{@render copy()}</CodeBlockActions>
  {/if}
  <CodeBlockContent lineNumbers={numbers !== undefined && numbers !== ""} startLine={view.start} {wrap}>{@render lines(view.items)}</CodeBlockContent>
</CodeBlock>
