<script lang="ts">
  import type { HighlightedLine } from "../../../src/internal/highlight-core.ts";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CodeBlockLineProps, CodeBlockLineSlots } from "../types.ts";

  let { kind, tokens, children, ...rest }: SvelteProps<CodeBlockLineProps, never, CodeBlockLineSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> & { tokens?: HighlightedLine } = $props();

  const plain = $derived(tokens?.length === 1 && !tokens[0]?.style ? tokens[0]?.content : undefined);
  const styleOf = (style: Record<string, string> | undefined) => (style ? Object.entries(style).map(([name, value]) => `${name}: ${value}`).join("; ") : undefined);
</script>

<span {...rest} data-slot="code-block-line" data-kind={kind}><span data-slot="code-block-line-content">{#if children}{@render children()}{:else if !tokens?.length || plain === ""}{"\n"}{:else if plain !== undefined}<span>{plain}</span>{:else}<span>{#each tokens as token, index (index)}<span style={styleOf(token.style)}>{token.content}</span>{/each}</span>{/if}</span></span>
