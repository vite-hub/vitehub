<script module lang="ts">
  export interface CommentImageStackProps {
    images: readonly CommentStackImage[];
    disabled?: boolean;
    origin?: () => Element | null | undefined;
    previewImage?: (image: HTMLImageElement, name: string) => void;
    onRemove?: (key: string) => void;
  }
</script>

<script lang="ts">
  import { commentIcons, createImageStack, pictureLabel, stackBounds, stackVariables } from "@vite-hub/ui/comments/core";
  import type { CommentStackImage, ImageStackView } from "@vite-hub/ui/comments/core";
  import { untrack } from "svelte";
  import { RollNumber } from "../../motion/svelte/index.ts";
  import CommentButton from "./CommentButton.svelte";
  import ImageDialog from "./ImageDialog.svelte";
  import { useImageZoom } from "./zoom.svelte.ts";

  let { images, disabled = false, origin, previewImage, onRemove }: CommentImageStackProps = $props();

  let root: HTMLElement | undefined;
  let cards: HTMLElement | undefined;
  const thumbnails = $state<HTMLElement[]>([]);
  const view = $state<ImageStackView>({ bounds: stackBounds(), fanned: false });
  const pictures = $derived(images.map(({ key, name, url }) => ({ key, name, src: url })));
  const zoom = useImageZoom(() => pictures, (index) => thumbnails[index]);
  const stack = createImageStack(view, {
    cards: () => cards,
    count: () => images.length,
    origin: () => origin?.(),
    root: () => root,
    zoomed: () => zoom.current !== null,
  });
  const count = $derived(images.length);
  const label = $derived(pictureLabel(count));
  const variables = $derived(stackVariables(view, count));
  const signature = $derived(`${pictures.map((image) => image.key).join("\u0000")}|${view.fanned}`);

  $effect(() => stack.connect());
  let first = true;
  $effect.pre(() => {
    void signature;
    if (!first) untrack(stack.beforeUpdate);
  });
  $effect(() => {
    void signature;
    if (first) first = false;
    else untrack(stack.updated);
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  aria-label={`Attached ${label}`}
  bind:this={root}
  data-fanned={view.fanned ? "true" : undefined}
  data-slot="comment-image-stack"
  onfocusin={stack.on.focusin}
  onfocusout={stack.on.focusout}
  onkeydown={stack.on.keydown}
  onpointerenter={stack.on.pointerenter}
  onpointerleave={stack.on.pointerleave}
  role="group"
  style:--vh-fan-count={variables["--vh-fan-count"]}
  style:--vh-fan-left={variables["--vh-fan-left"]}
  style:--vh-fan-offset={variables["--vh-fan-offset"]}
  style:--vh-fan-room={variables["--vh-fan-room"]}
>
  <button aria-expanded={view.fanned} aria-label={`Show ${label}`} data-slot="comment-image-stack-toggle" onclick={stack.on.toggle} type="button"></button>
  <div bind:this={cards} data-below={view.bounds.below ? "" : undefined} data-scrollable={view.fanned && view.bounds.scrollable ? "true" : undefined} data-slot="comment-image-stack-cards">
    {#each pictures as image, index (image.key)}
      <div data-key={image.key} data-slot="comment-image-stack-card" inert={!view.fanned} style:--vh-stack-depth={count - 1 - index}>
        <button
          aria-label={`Preview ${image.name}`}
          bind:this={thumbnails[index]}
          class="vh-image-preview vh-image-preview--compact"
          onclick={() => {
            const thumbnail = thumbnails[index]?.querySelector("img");
            if (previewImage && thumbnail) previewImage(thumbnail, image.name);
            else zoom.open(index);
          }}
          title={image.name}
          type="button"
        >
          {#if zoom.isFailed(image)}
            <span class="vh-image-unavailable">Image unavailable</span>
          {:else}
            <img alt={image.name} loading="lazy" onerror={() => zoom.markFailed(image)} src={image.src} />
          {/if}
        </button>
        <CommentButton aria-label={`Remove ${image.name}`} color="neutral" data-slot="comment-image-stack-remove" {disabled} icon={commentIcons.close} onclick={() => onRemove?.(image.key)} size="xs" square variant="ghost" />
      </div>
    {/each}
  </div>
  {#if count > 1}
    <RollNumber value={count}>
      {#snippet render({ props: number, children })}<span {...number} aria-hidden="true" data-slot="comment-image-stack-count">{@render children?.()}</span>{/snippet}
    </RollNumber>
  {/if}
  {#if !previewImage}<ImageDialog images={pictures} {zoom} />{/if}
</div>
