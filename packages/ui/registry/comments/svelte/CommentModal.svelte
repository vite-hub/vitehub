<script lang="ts">
  import { Dialog as DialogRoot, DialogBackdrop, DialogContent } from "@ui-sdk/svelte/dialog";
  import type { Snippet } from "svelte";

  let { open, title, content, overlay, onClose, children }: {
    open: boolean;
    title: string;
    content: string;
    overlay: string;
    onClose: () => void;
    children?: Snippet;
  } = $props();
</script>

<DialogRoot bind:open={() => open, (next) => next || onClose()}>
  <DialogBackdrop class={overlay} />
  <DialogContent aria-label={title} class={content}>{@render children?.()}</DialogContent>
</DialogRoot>
