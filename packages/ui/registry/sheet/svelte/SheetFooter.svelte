<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLElement> = $props();
</script>

<div {...rest} data-slot="sheet-footer">{@render children?.()}</div>
