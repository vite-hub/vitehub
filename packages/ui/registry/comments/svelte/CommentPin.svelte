<script module lang="ts">
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentPinEmits, CommentPinProps as CommentPinContract } from "../types.ts";

  export type CommentPinProps = SvelteProps<CommentPinContract, CommentPinEmits> & { "data-thread-id"?: string; "data-shape"?: string; "data-pending"?: string; "data-failed"?: string };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "@vite-hub/ui/comment-marks.css";
  import "../comments.css";
  import { commentPinLabel, createPinHover } from "@vite-hub/ui/comments/core";
  import { AvatarStack } from "../../avatar-stack/svelte/index.ts";
  import { toPerson } from "../person.ts";

  let { number, author, status = "open", excerpt, active = false, draft = false, onSelect, onHover, onLeave, ...attributes }: CommentPinProps = $props();

  const label = $derived(commentPinLabel({ author, draft, excerpt, number, status }));
  const hover = createPinHover({ hover: () => onHover?.(), leave: () => onLeave?.() });
</script>

<button
  aria-expanded={draft ? undefined : active}
  aria-label={label}
  data-active={active ? "true" : undefined}
  data-draft={draft ? "true" : undefined}
  data-slot="comment-pin"
  {...attributes}
  data-status={status}
  onblur={hover.blur}
  onclick={() => onSelect?.()}
  onfocus={hover.focus}
  onpointerenter={hover.pointerenter}
  onpointerleave={hover.pointerleave}
  type="button"
>
  {#if author}<AvatarStack aria-hidden="true" people={[toPerson(author)]} size="sm" />{/if}
  {#if !draft && number !== undefined}<span data-slot="comment-pin-number">{number}</span>{/if}
</button>
