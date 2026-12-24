<script setup lang="ts">
import "./browser-frame-example.css";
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
