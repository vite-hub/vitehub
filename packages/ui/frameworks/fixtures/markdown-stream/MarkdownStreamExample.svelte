<script lang="ts">
  import { Markdown } from "../../.generated/svelte/components/vitehub/markdown/index.ts";
  import { chunks, whole } from "./chunks.ts";

  let count = $state(0);
  let elsewhere = $state(false);
  const value = $derived(chunks.slice(0, count).join(""));
</script>

<div data-slot="example-stream">
  <button data-slot="example-next" type="button" disabled={count >= chunks.length} onclick={() => (count += 1)}>Next chunk</button>
  <button data-slot="example-whole" type="button" onclick={() => (elsewhere = true)}>Whole text</button>
  <p data-slot="example-count">{`Chunk ${count} of ${chunks.length}`}</p>
  <div data-slot="example-streamed"><Markdown {value} streaming={count < chunks.length} /></div>
  {#if elsewhere}<div data-slot="example-final"><Markdown value={whole} /></div>{/if}
</div>
