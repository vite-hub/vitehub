<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  let { children, ...rest }: Omit<HTMLAttributes<HTMLDivElement>, "children"> & { children?: Snippet } = $props();
</script>

<div {...rest} data-slot="code-block-actions">{@render children?.()}</div>
