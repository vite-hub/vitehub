<script lang="ts">
  import { MenuSeparator as Part } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";

  let props: Omit<ComponentProps<typeof Part>, "render"> = $props();
</script>

<Part {...props}>
  {#snippet render({ props: part })}<div {...part} data-slot="dropdown-menu-separator"></div>{/snippet}
</Part>
