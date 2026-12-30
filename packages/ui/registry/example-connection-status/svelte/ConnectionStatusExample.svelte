<script lang="ts">
  import "../connection-status-example.css";
  import { Button } from "../../button/svelte/index.ts";
  import { ConnectionStatus, ConnectionStatusIndicator, ConnectionStatusLabel } from "../../connection-status/svelte/index.ts";

  let online = $state(true);
</script>

<div data-slot="example-connection-status" class="example-connection-status">
  <ConnectionStatus status="connecting" />
  <ConnectionStatus status="connected" />
  <ConnectionStatus status="connected">
    {#snippet children({ state })}
      <ConnectionStatusIndicator />
      <ConnectionStatusLabel>{state === "connected" ? "Live" : state}</ConnectionStatusLabel>
    {/snippet}
  </ConnectionStatus>
  <ConnectionStatus status={online ? "connected" : "disconnected"} />
  <div data-slot="example-connection-status-actions"><Button size="sm" label={online ? "Disconnect" : "Connect"} onclick={() => (online = !online)} /></div>
</div>
