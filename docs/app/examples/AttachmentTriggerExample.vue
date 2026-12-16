<script setup lang="ts">
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { Icon } from "@vite-hub/ui";
const open = ref(false);
</script>

<template>
  <div class="flex w-full max-w-sm flex-col gap-4">
    <Attachment class="w-full">
      <AttachmentMedia>
        <Icon name="i-lucide-file-search" />
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle>research-summary.pdf</AttachmentTitle>
        <AttachmentDescription>Open the preview dialog</AttachmentDescription>
      </AttachmentContent>
      <AttachmentActions>
        <AttachmentAction label="Copy the link to research-summary.pdf"><Icon name="i-lucide-copy" /></AttachmentAction>
        <AttachmentAction label="Remove research-summary.pdf" />
      </AttachmentActions>
      <AttachmentTrigger aria-label="Preview research-summary.pdf" @click="open = true" />
    </Attachment>
    <Dialog
      v-model:open="open">
      <DialogBackdrop />
      <DialogContent>
        <DialogTitle>research-summary.pdf</DialogTitle>
        <DialogDescription>The attachment trigger fills the card and opens this dialog. The actions stay clickable above it.</DialogDescription>
        <DialogClose aria-label="Close"><Icon name="i-lucide-x" /></DialogClose>
      </DialogContent>
    </Dialog>
  </div>
</template>
