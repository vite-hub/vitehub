<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: HTMLAttributes<HTMLSpanElement> = $props();
</script>

<span {...rest} data-slot="status-label">{@render children?.()}</span>
