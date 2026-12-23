<script lang="ts">
  import type { ChatStatus } from "ai";
  import { PromptInput, PromptInputAttach, PromptInputAttachments, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "../../.generated/svelte/components/vitehub/prompt-input/index.ts";

  let status = $state<ChatStatus>("ready");
  let disabled = $state(false);
  let readonly = $state(false);
  let log = $state("Nothing yet.");
  let attachClicks = $state(0);
  let sendClicks = $state(0);
  let sendOff = $state(false);

  function sendClick() {
    sendClicks++;
    log = "Send clicked.";
  }

  function stop() {
    status = "ready";
    log = "Stopped.";
  }
</script>

<div data-slot="example-prompt-input-states" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
  <PromptInput defaultValue="Draft" {status} {disabled} {readonly} onSubmit={(event) => { log = `Sent: ${event.text}`; }} onStop={stop}>
    <PromptInputAttachments />
    <PromptInputTextarea />
    <PromptInputToolbar>
      <PromptInputAttach onclick={() => { attachClicks++; }} />
      <PromptInputSubmit disabled={sendOff} onclick={sendClick} />
    </PromptInputToolbar>
  </PromptInput>
  <div>
    <button type="button" onclick={() => { disabled = !disabled; }}>Toggle disabled</button>
    <button type="button" onclick={() => { readonly = !readonly; }}>Toggle busy</button>
    <button type="button" onclick={() => { status = "streaming"; }}>Stream</button>
    <button type="button" onclick={() => { sendOff = !sendOff; }}>Toggle send off</button>
  </div>
  <p data-slot="example-prompt-input-states-log" role="status">{log}</p>
  <p data-slot="example-prompt-input-states-clicks">{`attach ${attachClicks}, send ${sendClicks}`}</p>
</div>
