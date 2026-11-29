<script setup lang="ts">
import { ExternalLink, X } from "@lucide/vue";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/vue/dialog";
import { computed, ref, watch } from "vue";
import type { MarkdownImageProps } from "./types.ts";

defineOptions({ name: "MarkdownImage", inheritAttrs: false });
const { src = "", alt = "", title } = defineProps<MarkdownImageProps>();

const failed = ref(false);
const label = computed(() => alt || title || "Image");
const shown = computed(() => isImageUrl(src));
watch(() => src, () => {
  failed.value = false;
});

function isImageUrl(value: string): boolean {
  if (!value) return false;
  if (/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i.test(value) || value.startsWith("blob:")) return true;
  try {
    const url = new URL(value, "https://vitehub.invalid");
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
</script>

<template>
  <span v-if="!shown" data-slot="markdown-image-unavailable">{{ label }}</span>
  <Dialog v-else presentation="dialog">
    <DialogTrigger data-slot="markdown-image" :aria-label="`Preview ${label}`" :title="title || label">
      <span v-if="failed" data-slot="markdown-image-unavailable">Image unavailable</span>
      <img v-else :src="src" :alt="label" loading="lazy" @error="failed = true">
    </DialogTrigger>
    <DialogBackdrop data-slot="markdown-image-backdrop" />
    <DialogContent data-slot="markdown-image-dialog">
      <div data-slot="markdown-image-toolbar">
        <DialogTitle data-slot="markdown-image-name" :title="label">{{ label }}</DialogTitle>
        <a data-slot="markdown-image-action" :href="src" target="_blank" rel="noreferrer" aria-label="Open original image"><ExternalLink aria-hidden="true" /></a>
        <DialogClose data-slot="markdown-image-action" aria-label="Close image preview"><X aria-hidden="true" /></DialogClose>
      </div>
      <p v-if="failed" data-slot="markdown-image-error" role="status">Image unavailable. The file may have been moved or deleted.</p>
      <img v-else data-slot="markdown-image-full" :src="src" :alt="label" @error="failed = true">
    </DialogContent>
  </Dialog>
</template>
