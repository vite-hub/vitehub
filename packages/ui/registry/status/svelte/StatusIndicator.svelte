<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";

  let rest: Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="status-indicator" aria-hidden="true"></span>
