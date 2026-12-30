<script lang="ts">
  import "../chat-app.css";
  import { onDestroy } from "svelte";
  import { Button } from "../../button/svelte/index.ts";
  import { ChatSession } from "../../chat-session/svelte/index.ts";
  import { PromptInput } from "../../prompt-input/svelte/index.ts";
  import { chatAppStart, createChatApp } from "../demo.ts";

  const view = $state(chatAppStart());
  const app = createChatApp(view);
  const selected = $derived(app.selected());

  onDestroy(app.stop);
</script>

<div data-slot="chat-app">
  <div data-slot="chat-app-layout">
    <nav data-slot="chat-app-sessions" aria-label="Chat sessions">
      {#each view.sessions as session (session.id)}
        <Button variant={session.id === view.selectedId ? "soft" : "ghost"} size="sm" aria-current={session.id === view.selectedId ? "page" : undefined} onclick={() => app.select(session.id)}>
          <span data-slot="chat-app-session-title">{session.title}</span>
        </Button>
      {/each}
    </nav>
    <ChatSession session={selected} status={view.status}>
      {#snippet composer()}
        {#if selected.messages.length === 0}<p data-slot="chat-app-empty">Ask a question or attach a log file.</p>{/if}
        {#key selected.id}
          <PromptInput bind:value={view.input} bind:files={view.files} accept="image/*,.txt,.log" status={view.status} placeholder="Message the Agent…" onSubmit={app.submit} onStop={app.stop} />
        {/key}
      {/snippet}
    </ChatSession>
  </div>
</div>
