<script module lang="ts">
  import type { AvatarStackPerson } from "../../avatar-stack/types.ts";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentToolbarSlots } from "../types.ts";
  import type { CommentsState } from "./comments.svelte.ts";

  export type CommentToolbarProps = SvelteProps<{ comments?: CommentsState; pageComposerOnEntry?: boolean; people?: AvatarStackPerson[] }, NoEmits, CommentToolbarSlots>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import List from "@lucide/svelte/icons/list";
  import SquarePen from "@lucide/svelte/icons/square-pen";
  import { untrack } from "svelte";
  import { AvatarStack } from "../../avatar-stack/svelte/index.ts";
  import CommentTrigger from "./CommentTrigger.svelte";
  import { useCommentsContext } from "./comments.svelte.ts";

  let { comments: given, pageComposerOnEntry, people = [], children, "mode-icon": modeIcon, "list-icon": listIcon, "page-icon": pageIcon }: CommentToolbarProps = $props();

  const comments = useCommentsContext(untrack(() => given));
  const open = $derived(comments.pageThreads.length);
</script>

<div aria-label="Comments" data-comments-ui="" data-slot="comment-toolbar" role="toolbar">
  <CommentTrigger
    active={comments.active}
    aria-keyshortcuts="C"
    aria-label="Comment mode"
    data-comment-button=""
    data-size="sm"
    data-slot="comment-toolbar-mode"
    data-square=""
    data-variant={comments.active ? "soft" : "ghost"}
    icon={modeIcon}
    iconOnly
    onclick={() => comments.toggle()}
    title={comments.active ? "Stop commenting (Esc)" : "Comment (C)"}
  />
  <button
    aria-label={`Comment list, ${open} on this page`}
    aria-pressed={comments.listOpen}
    data-comment-button=""
    data-size="sm"
    data-slot="comment-toolbar-list"
    data-variant={comments.listOpen ? "solid" : "ghost"}
    onclick={() => comments.setListOpen(!comments.listOpen)}
    type="button"
  >
    {#if listIcon}{@render listIcon()}{:else}<List aria-hidden="true" data-slot="comment-icon" />{/if}<span>{open}</span>
  </button>
  {#if !pageComposerOnEntry}
    <button
      aria-label="Comment on page"
      data-comment-button=""
      data-size="sm"
      data-slot="comment-toolbar-page"
      data-square=""
      data-variant="ghost"
      onclick={() => comments.startDraft("page")}
      title="Comment on the whole page"
      type="button"
    >
      {#if pageIcon}{@render pageIcon()}{:else}<SquarePen aria-hidden="true" data-slot="comment-icon" />{/if}
    </button>
  {/if}
  {#if people.length > 0}<AvatarStack {people} size="sm" variant="outline" />{/if}
  {@render children?.()}
</div>
