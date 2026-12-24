<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLElement> = $props();
</script>

<div {...rest} data-slot="sidebar-group-content">{@render children?.()}</div>
