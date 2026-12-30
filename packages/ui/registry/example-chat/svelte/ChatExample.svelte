<script lang="ts">
  import type { FileUIPart, UIMessage } from "ai";
  import { Chat } from "../../chat/svelte/index.ts";
  import { PromptInput } from "../../prompt-input/svelte/index.ts";
  import type { PromptInputSubmitEvent } from "../../prompt-input/svelte/index.ts";

  let input = $state("");
  let files = $state<readonly FileUIPart[]>([]);
  let messages = $state<UIMessage[]>([
    { id: "user-1", role: "user", parts: [{ type: "text", text: "Why did the 09:05 deploy fail?" }] },
    { id: "assistant-1", role: "assistant", parts: [{ type: "text", state: "done", text: "The build ran out of memory while it generated **4,000 pages**. Raise the memory limit or split the prerender step." }] },
  ]);

  function submit({ text, files: attached }: PromptInputSubmitEvent) {
    const parts: UIMessage["parts"] = text ? [{ type: "text", text }, ...attached] : [...attached];
    messages = [...messages, { id: `user-${messages.length + 1}`, role: "user", parts }];
    input = "";
    files = [];
  }
</script>

<div data-slot="example-chat" style="height: 24rem; min-width: 0">
  <Chat {messages}>
    {#snippet composer()}
      <PromptInput bind:value={input} bind:files placeholder="Ask the Agent…" onSubmit={submit} />
    {/snippet}
  </Chat>
</div>
