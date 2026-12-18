<script setup lang="ts">
import { ref } from "vue";
import { BrowserFrame, type BrowserFrameViewport } from "../browser-frame/index.ts";

const viewport = ref<BrowserFrameViewport>("desktop");
const rulers = ref(true);
const loading = ref(false);

function reload() {
  loading.value = true;
  setTimeout(() => (loading.value = false), 800);
}
</script>

<template>
  <div data-slot="example-browser-frame" class="example-browser-frame">
    <BrowserFrame
      v-model:rulers="rulers"
      v-model:viewport="viewport"
      :controls="['dots', 'reload', 'address', 'viewport', 'rulers', 'open']"
      href="https://example.com/blog/hello"
      :loading="loading"
      url="example.com/blog/hello"
      @reload="reload"
    >
      <article class="example-browser-frame-page">
        <h2>Hello</h2>
        <p>This page renders inside the frame. Switch to the phone, or show the rulers to read its width.</p>
      </article>
    </BrowserFrame>
  </div>
</template>

<style scoped>
.example-browser-frame { display: flex; flex-direction: column; height: 32rem; }
.example-browser-frame-page { display: flex; flex-direction: column; font-size: 0.875rem; gap: 0.75rem; height: 100%; padding: 1.5rem; }
.example-browser-frame-page h2 { font-size: 1.25rem; font-weight: 600; margin: 0; }
.example-browser-frame-page p { margin: 0; }
</style>
