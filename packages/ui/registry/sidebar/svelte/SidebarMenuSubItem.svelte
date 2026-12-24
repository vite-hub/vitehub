<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLElement> = $props();
</script>

<li {...rest} data-slot="sidebar-menu-sub-item">{@render children?.()}</li>
