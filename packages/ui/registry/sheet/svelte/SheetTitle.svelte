<script lang="ts">
  import { DrawerTitle as Part } from "@ui-sdk/svelte/drawer";
  import type { ComponentProps } from "svelte";

  let props: Omit<ComponentProps<typeof Part>, "render"> = $props();
</script>

<Part {...props}>
  {#snippet render({ props: part, state, children })}<h2 {...part} data-slot="sheet-title">{@render children?.(state)}</h2>{/snippet}
</Part>
