<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLElement> = $props();
</script>

<li {...rest} data-slot="sidebar-menu-item">{@render children?.()}</li>
