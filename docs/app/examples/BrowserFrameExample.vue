<script setup lang="ts">
import { BrowserFrame } from "@vite-hub/ui";
import type { BrowserFrameViewport } from "@vite-hub/ui";

const viewport = ref<BrowserFrameViewport>("desktop");
const rulers = ref(true);
const loading = ref(false);

function reload() {
  loading.value = true;
  setTimeout(() => (loading.value = false), 800);
}
</script>

<template>
  <div class="flex h-[32rem] flex-col">
    <BrowserFrame
      v-model:rulers="rulers"
      v-model:viewport="viewport"
      :controls="['dots', 'reload', 'address', 'viewport', 'rulers', 'open']"
      href="https://example.com/blog/hello"
      :loading="loading"
      url="example.com/blog/hello"
      @reload="reload"
    >
      <article class="flex h-full flex-col gap-3 p-6">
        <h2 class="text-xl font-semibold text-highlighted">
          Hello
        </h2>
        <p class="text-sm text-muted">
          This page renders inside the frame. Switch to the phone, or show the rulers to read its width.
        </p>
      </article>
    </BrowserFrame>
  </div>
</template>
