<script module lang="ts">
  import type { CommentsState } from "./comments.svelte.ts";

  export interface CommentFiltersProps {
    comments?: CommentsState;
  }
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import { commentFilterItems } from "@vite-hub/ui/comments/core";
  import { untrack } from "svelte";
  import { RollNumber } from "../../motion/svelte/index.ts";
  import { useCommentsContext } from "./comments.svelte.ts";

  let { comments: given }: CommentFiltersProps = $props();

  const comments = useCommentsContext(untrack(() => given));
  const filters = $derived(commentFilterItems(comments.counts).map((filter) => ({ ...filter, on: comments.filters[filter.key] })));
</script>

<div aria-label="Filter comments" data-slot="comment-filters" role="group">
  {#each filters as filter (filter.key)}
    <button
      aria-pressed={filter.on}
      data-active={filter.on ? "" : undefined}
      data-comment-button=""
      data-size="xs"
      data-slot="comment-filter"
      data-variant={filter.on ? "soft" : "ghost"}
      onclick={() => comments.setFilters({ [filter.key]: !filter.on })}
      type="button"
    >
      {#if filter.count === undefined}<span>{filter.label}</span>{:else}{`${filter.label} `}<RollNumber value={filter.count} />{/if}
    </button>
  {/each}
</div>
