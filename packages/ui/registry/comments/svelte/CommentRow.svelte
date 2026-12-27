<script module lang="ts">
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentRowPartSlots, CommentRowProps as CommentRowContract } from "../types.ts";

  export type CommentRowProps = SvelteProps<CommentRowContract, NoEmits, CommentRowPartSlots>;
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import { AvatarStack } from "../../avatar-stack/svelte/index.ts";
  import { RelativeTime } from "../../relative-time/svelte/index.ts";
  import { writerName, writerPerson } from "../person.ts";
  import { threadPreview } from "../row.ts";

  let { thread, detached = false, site = false, unnumbered = false, preview }: CommentRowProps = $props();

  const replies = $derived(thread.messages.length - 1);
</script>

{#if !unnumbered}<span data-slot="comment-list-number">{thread.n ? String(thread.n) : ""}</span>{/if}
<AvatarStack aria-hidden="true" people={[writerPerson(thread)]} size="sm" />
<span data-slot="comment-list-body">
  <span data-slot="comment-list-text">{#if preview}{@render preview()}{:else}{threadPreview(thread)}{/if}</span>
  <span data-slot="comment-list-meta">
    <span>{writerName(thread)}</span>
    <RelativeTime at={thread.updatedAt} />
    {#if replies > 0}<span>{`${replies} ${replies === 1 ? "reply" : "replies"}`}</span>{/if}
    {#if thread.status === "resolved"}<span>Resolved</span>{/if}
    {#if detached}<span data-slot="comment-list-detached">Detached</span>{/if}
    {#if site && thread.subject.kind === "page"}<span>{thread.subject.id}</span>{/if}
  </span>
</span>
