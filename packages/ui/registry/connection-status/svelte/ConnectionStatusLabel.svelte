<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ConnectionStatusLabelSlots, ConnectionStatusState } from "../types.ts";
  import { getConnectionState } from "./context.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, ConnectionStatusLabelSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
  const state = getConnectionState();
  const labels: Record<ConnectionStatusState, string> = { connected: "Connected", connecting: "Connecting", reconnecting: "Reconnecting" };
</script>

<span {...rest} data-slot="connection-status-label" data-status={state()}>{#if children}{@render children({ state: state() })}{:else}{labels[state()]}{/if}</span>
