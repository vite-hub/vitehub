<script lang="ts">
  import { commentIcons } from "@vite-hub/ui/comments/core";
  import type { GalleryImage } from "@vite-hub/ui/comments/core";
  import { RollNumber } from "../../motion/svelte/index.ts";
  import CommentButton from "./CommentButton.svelte";
  import CommentModal from "./CommentModal.svelte";
  import type { ImageZoom } from "./zoom.svelte.ts";

  let { zoom, images }: { zoom: ImageZoom; images: readonly GalleryImage[] } = $props();

  const current = $derived(zoom.current);
  const closing = $derived(zoom.closing);
  const active = $derived(current === null ? undefined : images[current]);
  const many = $derived(images.length > 1);
</script>

<CommentModal
  content="vh-image-dialog vh-image-gallery"
  onClose={() => void zoom.close()}
  open={current !== null}
  overlay={closing ? "vh-image-overlay vh-image-overlay--closing" : "vh-image-overlay"}
  title={active?.name ?? "Image"}
>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="vh-image-gallery__body" bind:this={zoom.refs.body} onkeydown={zoom.keydown}>
    <div class="vh-image-dialog__toolbar" data-closing={closing ? "true" : undefined}>
      <span class="vh-image-dialog__name" title={active?.name}>{active?.name}</span>
      {#if many}<span class="vh-image-gallery__count"><RollNumber value={(current ?? 0) + 1} />{` of ${images.length}`}</span>{/if}
      <CommentButton aria-label="Open original image" class="vh-image-dialog__action" color="neutral" external icon="i-lucide-external-link" rel="noreferrer" target="_blank" to={active?.src} variant="ghost" />
      <CommentButton aria-label="Close image preview" class="vh-image-dialog__action" color="neutral" icon={commentIcons.close} onclick={() => void zoom.close()} variant="ghost" />
    </div>
    <div class="vh-image-gallery__stage">
      {#if many}<CommentButton aria-label="Previous picture" class="vh-image-gallery__step vh-image-gallery__step--previous rounded-full" color="neutral" icon="i-lucide-chevron-left" onclick={() => zoom.go(-1)} variant="solid" />{/if}
      {#if active && zoom.isFailed(active)}
        <p class="vh-image-dialog__error" role="status">Image unavailable. The file may have been moved or deleted.</p>
      {:else}
        {#key active?.src}
          <img alt={active?.name ?? ""} class="vh-image-dialog__image" bind:this={zoom.refs.picture} onerror={() => active && zoom.markFailed(active)} src={active?.src} />
        {/key}
      {/if}
      {#if many}<CommentButton aria-label="Next picture" class="vh-image-gallery__step vh-image-gallery__step--next rounded-full" color="neutral" icon="i-lucide-chevron-right" onclick={() => zoom.go(1)} variant="solid" />{/if}
    </div>
  </div>
</CommentModal>
