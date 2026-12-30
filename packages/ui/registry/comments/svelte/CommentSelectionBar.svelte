<script module lang="ts">
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { Component, Snippet } from "svelte";
  import type { CommentSelectionBarEmits, CommentSelectionBarProps as CommentSelectionBarContract, CommentSelectionBarSlots, CommentSelectionHintProps } from "../types.ts";

  export type CommentSelectionBarProps = SvelteProps<CommentSelectionBarContract, CommentSelectionBarEmits, CommentSelectionBarSlots> & {
    tooltip?: Component<CommentSelectionHintProps & { children: Snippet }>;
  };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import Pencil from "@lucide/svelte/icons/pencil";
  import { commentSelectionActions } from "@vite-hub/ui/comments/core";
  import CommentGlyph from "./CommentGlyph.svelte";

  let { suggest = false, side = "top", tooltip: Tooltip, onComment, onSuggest, "comment-icon": commentIcon, "suggest-icon": suggestIcon }: CommentSelectionBarProps = $props();

  const actions = $derived(commentSelectionActions(suggest));
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div aria-label="Selected text" data-side={side} data-slot="comment-selection-bar" onmousedown={(event) => event.preventDefault()} role="group">
  {#each actions as action (action.name)}
    {#snippet button()}
      <button
        aria-keyshortcuts={action.key}
        data-action={action.name}
        data-slot="comment-selection-bar-action"
        onclick={() => (action.name === "comment" ? onComment?.() : onSuggest?.())}
        title={Tooltip ? undefined : `${action.hint} (${action.key})`}
        type="button"
      >
        {#if action.name === "comment"}
          {#if commentIcon}{@render commentIcon()}{:else}<CommentGlyph />{/if}
        {:else if suggestIcon}{@render suggestIcon()}{:else}<Pencil aria-hidden="true" data-slot="comment-icon" />{/if}{action.label}
      </button>
    {/snippet}
    {#if Tooltip}<Tooltip hint={action.hint} shortcut={action.key} {side}>{@render button()}</Tooltip>{:else}{@render button()}{/if}
  {/each}
</div>
