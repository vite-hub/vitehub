<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLElement> = $props();
</script>

<span {...rest} data-slot="dropdown-menu-shortcut" aria-hidden="true">{@render children?.()}</span>
