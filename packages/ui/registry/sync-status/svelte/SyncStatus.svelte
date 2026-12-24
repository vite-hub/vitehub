<script lang="ts">
  import "../../core/vitehub.css";
  import "../sync-status.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SyncStatusProps, SyncStatusSlots } from "../types.ts";
  import { setSyncStatus } from "./context.ts";
  import SyncStatusIndicator from "./SyncStatusIndicator.svelte";
  import SyncStatusLabel from "./SyncStatusLabel.svelte";

  let { status, children, ...rest }: SvelteProps<SyncStatusProps, NoEmits, SyncStatusSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
  setSyncStatus(() => status);
</script>

<div {...rest} data-slot="sync-status" data-status={status} role="status">
  {#if children}
    {@render children({ status })}
  {:else}
    <SyncStatusIndicator />
    <SyncStatusLabel />
  {/if}
</div>
