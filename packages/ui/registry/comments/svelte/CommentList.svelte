<script module lang="ts">
  import type { CommentThread } from "@vite-hub/comments/client";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentListEmits, CommentRowSlotScope } from "../types.ts";
  import type { Snippet } from "svelte";
  import type { CommentsState } from "./comments.svelte.ts";

  export type CommentListProps = SvelteProps<{ comments?: CommentsState; navigate?: (href: string) => void }, CommentListEmits> & {
    row?: Snippet<[CommentRowSlotScope]>;
    preview?: Snippet<[CommentRowSlotScope]>;
  };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import { commentListEmpty, commentScopes, selectCommentRow } from "@vite-hub/ui/comments/core";
  import { untrack } from "svelte";
  import { MotionList } from "../../motion/svelte/index.ts";
  import { rowSlotScope } from "../row.ts";
  import { deliveryAttributes } from "../status.ts";
  import CommentFilters from "./CommentFilters.svelte";
  import CommentRow from "./CommentRow.svelte";
  import { useCommentsContext } from "./comments.svelte.ts";

  let { comments: given, navigate, onSelect, row, preview }: CommentListProps = $props();

  const comments = useCommentsContext(untrack(() => given));
  const rows = $derived(comments.listed);
  const empty = $derived(commentListEmpty({ status: comments.status, threads: comments.threads.length }));

  const detachedOf = (thread: CommentThread) => comments.positions.get(thread.id)?.detached === true;

  function select(thread: CommentThread, event: MouseEvent) {
    onSelect?.({ thread });
    selectCommentRow({ close: comments.close, link: comments.link, open: comments.open, subject: comments.subject }, thread, event, navigate);
  }
</script>

<section aria-label="Comments" data-comments-ui="" data-slot="comment-list">
  <header data-slot="comment-list-header">
    <div aria-label="Scope" data-slot="comment-list-scopes" role="group">
      {#each commentScopes as scope (scope.value)}
        <button
          aria-pressed={comments.scope === scope.value}
          data-comment-button=""
          data-size="xs"
          data-slot="comment-list-scope"
          data-variant={comments.scope === scope.value ? "soft" : "ghost"}
          onclick={() => comments.setScope(scope.value)}
          type="button"
        >
          <span>{scope.label}</span>
        </button>
      {/each}
    </div>
    <CommentFilters {comments} />
  </header>
  {#if rows.length === 0}
    <p data-slot="comment-list-empty" role="status">{empty}</p>
  {:else}
    <MotionList>
      {#snippet render({ props: list, children })}<ol {...list} data-slot="comment-list-items">{@render children?.()}</ol>{/snippet}
      {#each rows as thread (thread.id)}
        {#snippet threadPreview()}{@render preview?.(rowSlotScope(thread))}{/snippet}
        <li>
          <a
            aria-current={comments.openId === thread.id ? "true" : undefined}
            data-detached={detachedOf(thread) ? "true" : undefined}
            data-focus-inset=""
            data-slot="comment-list-item"
            data-status={thread.status}
            {...deliveryAttributes(thread.delivery)}
            href={comments.link(thread)}
            onclick={(event) => select(thread, event)}
          >
            {#if row}{@render row(rowSlotScope(thread))}{:else}
              <CommentRow detached={detachedOf(thread)} preview={preview ? threadPreview : undefined} site={comments.scope === "site"} {thread} />
            {/if}
          </a>
        </li>
      {/each}
    </MotionList>
  {/if}
</section>
