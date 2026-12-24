<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { getConnectionState } from "./context.ts";

  let rest: HTMLAttributes<HTMLSpanElement> = $props();
  const state = getConnectionState();
</script>

<span {...rest} data-slot="connection-status-indicator" data-status={state()} aria-hidden="true"></span>
