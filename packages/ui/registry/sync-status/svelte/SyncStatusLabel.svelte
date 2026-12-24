<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { MorphText } from "../../motion/svelte/index.ts";
  import type { SyncStatusLabelSlots, SyncStatusValue } from "../types.ts";
  import { getSyncStatus } from "./context.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, SyncStatusLabelSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
  const status = getSyncStatus();
  const labels: Record<SyncStatusValue, string> = { error: "Not saved", loading: "Loading", synchronized: "Saved", synchronizing: "Saving" };
</script>

<span {...rest} data-slot="sync-status-label" data-status={status()}>{#if children}{@render children({ status: status() })}{:else}<MorphText text={labels[status()]} />{/if}</span>
