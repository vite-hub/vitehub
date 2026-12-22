<script lang="ts">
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

<div data-slot="example-browser-frame" style="display: flex; flex-direction: column; height: 32rem">
  <BrowserFrame
    bind:rulers
    bind:viewport
    controls={["dots", "reload", "address", "viewport", "rulers", "open"]}
    href="https://example.com/blog/hello"
    {loading}
    url="example.com/blog/hello"
    onReload={reload}
  >
    <article style="display: flex; flex-direction: column; font-size: 0.875rem; gap: 0.75rem; height: 100%; padding: 1.5rem">
      <h2 style="font-size: 1.25rem; font-weight: 600; margin: 0">Hello</h2>
      <p style="margin: 0">This page renders inside the frame. Switch to the phone, or show the rulers to read its width.</p>
    </article>
  </BrowserFrame>
</div>
