<script lang="ts">
  import type { ChatStatus } from "ai";
  import { PromptInput } from "../../.generated/svelte/components/vitehub/prompt-input/index.ts";

  let status = $state<ChatStatus>("ready");
  let disabled = $state(false);
  let readonly = $state(false);
  let log = $state("Nothing yet.");

  function stop() {
    status = "ready";
    log = "Stopped.";
  }
</script>

<div data-slot="example-prompt-input-states" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
  <PromptInput defaultValue="Draft" {status} {disabled} {readonly} onSubmit={(event) => { log = `Sent: ${event.text}`; }} onStop={stop} />
  <div>
    <button type="button" onclick={() => { disabled = !disabled; }}>Toggle disabled</button>
    <button type="button" onclick={() => { readonly = !readonly; }}>Toggle busy</button>
    <button type="button" onclick={() => { status = "streaming"; }}>Stream</button>
  </div>
  <p data-slot="example-prompt-input-states-log" role="status">{log}</p>
</div>
