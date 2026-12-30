<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { getSyncStatus } from "./context.ts";

  let rest: HTMLAttributes<HTMLSpanElement> = $props();
  const status = getSyncStatus();
</script>

<span {...rest} data-slot="sync-status-indicator" data-status={status()} aria-hidden="true"></span>
