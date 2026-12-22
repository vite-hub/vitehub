<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { BrowserFrame, type BrowserFrameViewport } from "../browser-frame/index.ts";

const viewport = ref<BrowserFrameViewport>("desktop");
const rulers = ref(true);
const loading = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

function reload() {
  loading.value = true;
  timer = setTimeout(() => (loading.value = false), 800);
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <div data-slot="example-browser-frame" style="display: flex; flex-direction: column; height: 32rem">
    <BrowserFrame
      v-model:rulers="rulers"
      v-model:viewport="viewport"
      :controls="['dots', 'reload', 'address', 'viewport', 'rulers', 'open']"
      href="https://example.com/blog/hello"
      :loading="loading"
      url="example.com/blog/hello"
      @reload="reload"
    >
      <article style="display: flex; flex-direction: column; font-size: 0.875rem; gap: 0.75rem; height: 100%; padding: 1.5rem">
        <h2 style="font-size: 1.25rem; font-weight: 600; margin: 0">Hello</h2>
        <p style="margin: 0">This page renders inside the frame. Switch to the phone, or show the rulers to read its width.</p>
      </article>
    </BrowserFrame>
  </div>
</template>
