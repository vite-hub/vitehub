<script lang="ts">
  import { drawnIcon } from "@vite-hub/ui/comments/core";
  import type { SVGAttributes } from "svelte/elements";

  let { name, ...rest }: SVGAttributes<SVGSVGElement> & { name: string } = $props();

  const drawn = $derived(drawnIcon(name));
</script>

<svg {...drawn.attributes} aria-hidden="true" data-slot="icon" {...rest} height="1em" viewBox="0 0 24 24" width="1em">
  {#each drawn.shapes as [tag, shape], index (index)}
    <svelte:element this={tag} {...shape} />
  {/each}
</svg>
