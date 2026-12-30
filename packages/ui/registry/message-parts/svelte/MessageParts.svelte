<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessagePartsProps as MessagePartsContract, MessagePartsSlots } from "../types.ts";

  type Replaced = "step" | "fallback";
  type Scope<Name extends keyof MessagePartsSlots> = Parameters<NonNullable<MessagePartsSlots[Name]>>[0];

  export type MessagePartsOverrides = { [Name in Exclude<keyof MessagePartsSlots, Replaced>]?: Snippet<[Scope<Name>, Snippet]> };
  export type MessagePartsProps = SvelteProps<MessagePartsContract, NoEmits, Pick<MessagePartsSlots, Replaced>> & MessagePartsOverrides & Omit<HTMLAttributes<HTMLDivElement>, "children" | keyof MessagePartsSlots>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../message-parts.css";
  import { MessageParts as MessagePartsRenderer } from "comark-ui/chat/svelte";
  import { Markdown, MarkdownImage } from "../../markdown/svelte/index.ts";
  import { imageOf } from "../image.ts";

  let { markdown, file, ...rest }: MessagePartsProps = $props();
</script>

{#snippet ownMarkdown({ value, streaming }: Scope<"markdown">)}
  <Markdown {value} {streaming} />
{/snippet}

{#snippet ownFile(block: Scope<"file">, standard: Snippet)}
  {#if imageOf(block)}<MarkdownImage src={imageOf(block)} alt={block.name} />{:else}{@render standard()}{/if}
{/snippet}

<MessagePartsRenderer {...rest} data-slot="message-parts" markdown={markdown ?? ownMarkdown} file={file ?? ownFile} />
