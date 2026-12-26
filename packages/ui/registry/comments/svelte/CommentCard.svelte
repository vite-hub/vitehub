<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommentCardEmits, CommentCardProps as CommentCardContract } from "../types.ts";

  export type CommentCardProps = SvelteProps<CommentCardContract, CommentCardEmits> & Omit<HTMLAttributes<HTMLElement>, "children"> & { children?: Snippet };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../comments.css";
  import { closesCommentCard, commentCardStyle, followCommentCard } from "@vite-hub/ui/comments/core";
  import type { CommentCardPlacement } from "@vite-hub/ui/comments/core";
  import { styleText } from "./style.ts";

  let { kind, anchor, inset, label, onClose, children, style, onkeydown, ...rest }: CommentCardProps = $props();

  let root = $state<HTMLElement>();
  let placement = $state<CommentCardPlacement>();

  $effect(() => {
    const element = root;
    const given = anchor;
    if (!element || !given) return;
    return followCommentCard(element, () => ({ kind, anchor: given, inset }), (next) => (placement = next));
  });

  const card = $derived(anchor ? placement : undefined);
  const thread = $derived(kind === "thread");
</script>

<section
  aria-label={label ?? (thread ? "Comment thread" : "New comment")}
  data-slot="comment-card"
  data-kind={kind}
  data-corner={card?.corner ?? "none"}
  data-positioned={card ? "" : undefined}
  data-docked={!anchor || anchor.rail ? "" : undefined}
  bind:this={root}
  role={thread ? "dialog" : undefined}
  style={[style, styleText(commentCardStyle(card))].filter(Boolean).join("; ") || undefined}
  onkeydown={(event) => {
    onkeydown?.(event);
    if (closesCommentCard(event)) onClose?.();
  }}
  {...rest}
>
  {@render children?.()}
</section>
