<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLElement> = $props();
</script>

<ul {...rest} data-slot="sidebar-menu-sub">{@render children?.()}</ul>
