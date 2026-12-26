<script module lang="ts">
  export interface ImageGalleryProps {
    images: readonly GalleryImage[];
  }
</script>

<script lang="ts">
  import { galleryTileCount as tileCount } from "@vite-hub/ui/comments/core";
  import type { GalleryImage } from "@vite-hub/ui/comments/core";
  import ImageDialog from "./ImageDialog.svelte";
  import { useImageZoom } from "./zoom.svelte.ts";

  let { images }: ImageGalleryProps = $props();

  const tiles = $state<HTMLElement[]>([]);
  const zoom = useImageZoom(() => images, (index) => tiles[Math.min(index, tileCount - 1)]);
  const count = $derived(images.length);
  const current = $derived(zoom.current);
</script>

<div data-count={Math.min(count, tileCount)} data-slot="comment-reply-images">
  {#each images.slice(0, tileCount) as image, index (image.key)}
    <button
      aria-label={`Preview ${image.name}`}
      bind:this={tiles[index]}
      data-open={current !== null && Math.min(current, tileCount - 1) === index ? "true" : undefined}
      data-slot="comment-reply-image"
      onclick={() => zoom.open(index)}
      title={image.name}
      type="button"
    >
      {#if zoom.isFailed(image)}
        <span class="vh-image-unavailable">Image unavailable</span>
      {:else}
        {#key image.src}<img alt="" loading="lazy" onerror={() => zoom.markFailed(image)} src={image.src} />{/key}
      {/if}
      {#if index === tileCount - 1 && count > tileCount}<span aria-hidden="true" data-slot="comment-reply-image-more">{`+${count - tileCount + 1}`}</span>{/if}
    </button>
  {/each}
  <ImageDialog {images} {zoom} />
</div>
