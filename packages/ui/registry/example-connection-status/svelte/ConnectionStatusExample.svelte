<script lang="ts">
  import { Button } from "../../button/svelte/index.ts";
  import { ConnectionStatus, ConnectionStatusIndicator, ConnectionStatusLabel } from "../../connection-status/svelte/index.ts";

  let online = $state(true);
</script>

<div data-slot="example-connection-status" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.5rem">
  <ConnectionStatus status="connecting" />
  <ConnectionStatus status="connected" />
  <ConnectionStatus status="connected">
    {#snippet children({ state })}
      <ConnectionStatusIndicator />
      <ConnectionStatusLabel>{state === "connected" ? "Live" : state}</ConnectionStatusLabel>
    {/snippet}
  </ConnectionStatus>
  <ConnectionStatus status={online ? "connected" : "disconnected"} />
  <Button size="sm" label={online ? "Disconnect" : "Connect"} onclick={() => (online = !online)} />
</div>
