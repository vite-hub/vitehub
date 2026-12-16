<script setup lang="ts">
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@ui-sdk/vue/dialog";
import { Icon } from "@vite-hub/ui";
const files = ["server/api/chat.post.ts", "server/agents/reviewer.ts", "nuxt.config.ts", "package.json"];
</script>

<template>
  <Trace class="w-full max-w-sm">
    <Dialog>
      <DialogTrigger>
        <TraceLine>
          <TraceIcon><Icon name="i-lucide-folder-open" /></TraceIcon>
          <TraceTitle>Explored {{ files.length }} files</TraceTitle>
          <TraceIcon><Icon name="i-lucide-chevron-right" /></TraceIcon>
        </TraceLine>
      </DialogTrigger>
      <DialogBackdrop />
      <DialogContent class="vh-docs-sheet p-5">
        <DialogTitle>Explored 4 files</DialogTitle>
        <DialogDescription>Files read while preparing the response.</DialogDescription>
        <DialogClose aria-label="Close"><Icon name="i-lucide-x" /></DialogClose>
        <ul class="flex flex-col gap-2 font-mono text-xs">
          <li v-for="file in files" :key="file">
            {{ file }}
          </li>
        </ul>
      </DialogContent>
    </Dialog>
  </Trace>
</template>
