<script lang="ts">
  import type { HTMLAnchorAttributes } from "svelte/elements";

  let { to, children, ...rest }: HTMLAnchorAttributes & { to?: string } = $props();
</script>

<a {...rest} href={to} data-link="">{@render children?.()}</a>
