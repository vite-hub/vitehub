<script lang="ts">
  import { drawnEditorIcon } from "@vite-hub/ui/editor/core";

  let { name, bare = false }: { name?: string, bare?: boolean } = $props();
  const icon = $derived(drawnEditorIcon(name));
</script>

{#if icon}
  <svg {...icon.paint} aria-hidden="true" data-slot={bare ? undefined : "icon"} height="1em" viewBox="0 0 24 24" width="1em">
    {#each icon.shapes as [tag, shape]}
      <svelte:element this={tag} {...shape} />
    {/each}
  </svg>
{/if}
