<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLElement> = $props();
</script>

<main {...rest} data-slot="sidebar-inset">{@render children?.()}</main>
