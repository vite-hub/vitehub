<script lang="ts">
  import { DrawerDescription as Part } from "@ui-sdk/svelte/drawer";
  import type { ComponentProps } from "svelte";

  let props: Omit<ComponentProps<typeof Part>, "render"> = $props();
</script>

<Part {...props}>
  {#snippet render({ props: part, state, children })}<p {...part} data-slot="sheet-description">{@render children?.(state)}</p>{/snippet}
</Part>
