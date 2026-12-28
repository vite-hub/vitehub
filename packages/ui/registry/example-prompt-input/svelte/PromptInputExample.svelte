<script lang="ts">
  import type { FileUIPart } from "ai";
  import { PromptInput } from "../../prompt-input/svelte/index.ts";

  let text = $state("");
  let files = $state<readonly FileUIPart[]>([]);
  let sent = $state("");
</script>

<div data-slot="example-prompt-input" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
  <PromptInput bind:value={text} bind:files accept="image/*,.txt" placeholder="Ask the Agent…" onSubmit={(event) => { sent = event.text; }} />
  <p data-slot="example-prompt-input-sent" role="status">{sent ? `Sent: ${sent}` : "Nothing sent yet."}</p>
</div>
