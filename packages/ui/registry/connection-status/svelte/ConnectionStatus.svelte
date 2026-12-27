<script lang="ts">
  import "../../core/vitehub.css";
  import "../connection-status.css";
  import { onDestroy, untrack } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { createConnectionState } from "../core.ts";
  import type { ConnectionStatusProps, ConnectionStatusSlots } from "../types.ts";
  import ConnectionStatusIndicator from "./ConnectionStatusIndicator.svelte";
  import ConnectionStatusLabel from "./ConnectionStatusLabel.svelte";
  import { setConnectionState } from "./context.ts";

  let { status, delay = 1_500, children, ...rest }: SvelteProps<ConnectionStatusProps, NoEmits, ConnectionStatusSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();

  const machine = createConnectionState(untrack(() => status), (next) => (state = next));
  let state = $state(machine.state());
  $effect(() => machine.set(status, untrack(() => delay)));
  onDestroy(machine.stop);
  setConnectionState(() => state);
</script>

<div {...rest} data-slot="connection-status" data-status={state} role="status">
  {#if children}
    {@render children({ state })}
  {:else}
    <ConnectionStatusIndicator />
    <ConnectionStatusLabel />
  {/if}
</div>
