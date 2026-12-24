<script lang="ts">
  import { Markdown } from "../../.generated/svelte/components/vitehub/markdown/index.ts";
  import CallerPre from "./CallerPre.svelte";
  import { document, missing, text } from "./document.ts";

  let html = $state(false);
  let broken = $state(false);
  const plugins = [{ name: "html" }];
  const components = { pre: CallerPre };
</script>

<div data-slot="example-states">
  <div data-slot="example-document"><Markdown value={document} /></div>
  <div data-slot="example-caller"><Markdown value={text} {components} /></div>
  <div data-slot="example-still" data-motion="none"><Markdown value={document} /></div>
  <button data-slot="example-missing-button" type="button" onclick={() => (broken = true)}>Add a missing image</button>
  {#if broken}<div data-slot="example-missing"><Markdown value={missing} /></div>{/if}
  <button data-slot="example-html-button" type="button" onclick={() => (html = true)}>Add the html plugin</button>
  {#if html}
    <div data-slot="example-html">
      <svelte:boundary>
        <Markdown value={text} {plugins} />
        {#snippet failed(error)}<p data-slot="example-error">{String(error)}</p>{/snippet}
      </svelte:boundary>
    </div>
  {/if}
</div>
