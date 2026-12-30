<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentTriggerProps as CommentTriggerContract, CommentTriggerSlots } from "../types.ts";

  export type CommentTriggerProps = SvelteProps<CommentTriggerContract, NoEmits, Omit<CommentTriggerSlots, "count">> & Omit<HTMLButtonAttributes, "children" | "type"> & {
    countBadge?: Snippet<[{ count: number }]>;
  };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import { commentTriggerName } from "@vite-hub/ui/comments/core";
  import CommentGlyph from "./CommentGlyph.svelte";

  let { active, count, unseen, iconOnly, href, icon, children, countBadge, element = $bindable(), ...rest }: CommentTriggerProps & { element?: HTMLElement } = $props();

  const trigger = $derived(commentTriggerName({ active, count, unseen }));
  const attributes = $derived({
    "aria-label": trigger.name,
    "aria-pressed": href || rest["aria-expanded"] !== undefined ? undefined : active,
    "data-chosen": active ? "" : undefined,
    "data-comment-trigger": "",
    "data-slot": "comment-trigger",
    ...rest,
  });
</script>

{#snippet content()}
  {#if icon}{@render icon()}{:else}<CommentGlyph {active} leading={!!href} />{/if}
  {#if !iconOnly}{#if children}{@render children()}{:else}<span data-slot="label">Comments</span>{/if}{/if}
  {#if count}{#if countBadge}{@render countBadge({ count })}{:else}<span class="count" data-slot="comment-count">{count}</span>{/if}{/if}
  {#if trigger.fresh}<span data-slot="comment-count" data-unseen="">{trigger.fresh} new</span>{/if}
{/snippet}

{#if href}
  <a bind:this={element} {...attributes as HTMLAnchorAttributes} {href}>{@render content()}</a>
{:else}
  <button bind:this={element} {...attributes} type="button">{@render content()}</button>
{/if}
