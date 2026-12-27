<script lang="ts">
  import { MenuSubContent as Part } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";

  let props: Omit<ComponentProps<typeof Part>, "render"> = $props();
</script>

<Part {...props}>
  {#snippet render({ props: part, state, children })}<div {...part} data-slot="dropdown-menu-sub-content">{@render children?.(state)}</div>{/snippet}
</Part>
