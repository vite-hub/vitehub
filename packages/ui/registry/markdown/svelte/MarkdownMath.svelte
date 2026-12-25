<script lang="ts">
  import { loadKatex, mathView } from "@vite-hub/ui/markdown/string-core";
  import type { Katex } from "@vite-hub/ui/markdown/string-core";
  import { onMount } from "svelte";

  let { content = "", class: className = "" }: { content?: string; class?: string } = $props();

  let katex = $state.raw<Katex>();
  onMount(() => {
    let active = true;
    loadKatex().then(module => {
      if (active) katex = module;
    }).catch(() => undefined);
    return () => {
      active = false;
    };
  });

  const view = $derived(mathView(katex, content, className));
</script>

{#if view.html === undefined}
  <svelte:element this={view.block ? "pre" : "code"} class="vh-math-fallback">{content}</svelte:element>
{:else}
  <svelte:element this={view.block ? "div" : "span"} class={className}>{@html view.html}</svelte:element>
{/if}
