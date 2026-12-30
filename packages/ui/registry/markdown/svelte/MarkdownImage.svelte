<script module lang="ts">
  export interface MarkdownImageProps {
    src?: string;
    alt?: string;
    title?: string;
  }
</script>

<script lang="ts">
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import X from "@lucide/svelte/icons/x";
  import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/svelte/dialog";
  import { isImageUrl } from "../content.ts";

  let { src = "", alt = "", title }: MarkdownImageProps = $props();

  let failedSource = $state<string>();
  const failed = $derived(failedSource === src);
  const label = $derived(alt || title || "Image");
</script>

{#if !isImageUrl(src)}
  <span data-slot="markdown-image-unavailable">{label}</span>
{:else}
  <Dialog presentation="dialog">
    <DialogTrigger data-markdown-image="" aria-label={`Preview ${label}`} title={title || label}>
      {#if failed}<span data-slot="markdown-image-unavailable">Image unavailable</span>{:else}<img {src} alt={label} loading="lazy" onerror={() => (failedSource = src)} />{/if}
    </DialogTrigger>
    <DialogBackdrop data-markdown-image="" />
    <DialogContent data-markdown-image="" data-not-typeset="">
      <div data-slot="markdown-image-toolbar">
        <DialogTitle title={label}>{label}</DialogTitle>
        <a data-markdown-image-action="" href={src} target="_blank" rel="noreferrer" aria-label="Open original image"><ExternalLink aria-hidden="true" /></a>
        <DialogClose data-markdown-image-action="" aria-label="Close image preview"><X aria-hidden="true" /></DialogClose>
      </div>
      {#if failed}
        <p data-slot="markdown-image-error" role="status">Image unavailable. The file may have been moved or deleted.</p>
      {:else}
        <img data-slot="markdown-image-full" {src} alt={label} onerror={() => (failedSource = src)} />
      {/if}
    </DialogContent>
  </Dialog>
{/if}
