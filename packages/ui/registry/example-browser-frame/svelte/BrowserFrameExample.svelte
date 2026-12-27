<script lang="ts">
  import "../browser-frame-example.css";
  import { onDestroy } from "svelte";
  import { BrowserFrame, type BrowserFrameViewport } from "../../browser-frame/svelte/index.ts";

  let viewport = $state<BrowserFrameViewport>("desktop");
  let rulers = $state(true);
  let loading = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reload() {
    loading = true;
    timer = setTimeout(() => (loading = false), 800);
  }
  onDestroy(() => clearTimeout(timer));
</script>

<div data-slot="example-browser-frame" class="example-browser-frame">
  <BrowserFrame
    bind:rulers
    bind:viewport
    controls={["dots", "reload", "address", "viewport", "rulers", "open"]}
    href="https://example.com/blog/hello"
    {loading}
    url="example.com/blog/hello"
    onReload={reload}
  >
    <article class="example-browser-frame-page">
      <h2>Hello</h2>
      <p>This page renders inside the frame. Switch to the phone, or show the rulers to read its width.</p>
    </article>
  </BrowserFrame>
</div>
