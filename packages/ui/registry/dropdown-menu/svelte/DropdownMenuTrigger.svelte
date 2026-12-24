<script lang="ts">
  import { MenuTrigger as Part } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";

  let props: Omit<ComponentProps<typeof Part>, "render"> = $props();
</script>

<Part {...props}>
  {#snippet render({ props: part, state, children })}<button {...part} data-slot="dropdown-menu-trigger">{@render children?.(state)}</button>{/snippet}
</Part>
