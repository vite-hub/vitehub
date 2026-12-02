<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, ref } from "vue";

import ConsoleField from "./console-field.vue";
import ConsoleInput from "./console-input.vue";

import type { ConsoleMediaItem, ConsoleMediaRequest } from "../client/media";
import ConsoleDialog from "./console-dialog.vue";

import Icon from "./console-icon.vue";

/**
 * The editor's own image picker, used when no media picker is provided. It inserts an image by Blob path or URL, since
 * uploading from the Console needs a media library. Pasted or dropped files are named so the person knows which path to
 * enter after uploading them elsewhere.
 */
const open = ref(false);
const request = ref<ConsoleMediaRequest>();
const src = ref("");
const alt = ref("");
const srcInput = ref<{ inputRef?: HTMLInputElement }>();
let settle: ((items: ConsoleMediaItem[]) => void) | undefined;

const files = computed(() => request.value?.files.map(file => file.name) ?? []);

function finish(items: ConsoleMediaItem[]): void {
  settle?.(items);
  settle = undefined;
  open.value = false;
}

function insert(): void {
  const value = src.value.trim();
  if (!value) return;
  finish([alt.value.trim() ? { alt: alt.value.trim(), src: value } : { src: value }]);
}

/** Asks for one image. Resolves to an empty list when the person cancels. */
function pick(next: ConsoleMediaRequest): Promise<ConsoleMediaItem[]> {
  settle?.([]);
  request.value = next;
  src.value = "";
  alt.value = next.files[0]?.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ") ?? "";
  open.value = true;
  void nextTick(() => srcInput.value?.inputRef?.focus());
  return new Promise(resolve => (settle = resolve));
}

defineExpose({ pick });
</script>

<template>
  <ConsoleDialog
    :open="open"
    title="Insert image"
    description="Enter the Blob path or URL of the image. The Markdown stores it as written."
    :ui="{ content: 'sm:max-w-[540px]' }"
    @update:open="(value) => { if (!value) finish([]) }"
  >
    <template #body>
      <form id="vitehub-media-dialog" class="grid gap-4" @submit.prevent="insert">
        <p v-if="files.length" class="rounded-md bg-elevated/60 px-3 py-2 text-xs text-muted">
          The Console can't upload {{ files.join(", ") }} yet. Upload it to a Blob store, then enter its path.
        </p>
        <ConsoleField label="Blob path or URL" required>
          <ConsoleInput ref="srcInput" v-model="src" class="w-full font-mono" placeholder="media/launch-cover.png" autocomplete="off" />
        </ConsoleField>
        <ConsoleField label="Alt text" description="Describes the image for people who can't see it.">
          <ConsoleInput v-model="alt" class="w-full" placeholder="The Console editor with the slash menu open" autocomplete="off" />
        </ConsoleField>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="finish([])"><span data-slot="label">Cancel</span></Button>
        <Button form="vitehub-media-dialog" data-variant="solid" data-size="sm" type="submit" :disabled="!src.trim()"><span data-slot="label">Insert</span></Button>
      </div>
    </template>
  </ConsoleDialog>
</template>
