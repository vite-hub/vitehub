<script lang="ts">
  import { createCommentsClient } from "@vite-hub/comments/client";
  import type { CommentMessage, CommentStatus, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
  import { createMemoryTransport } from "@vite-hub/comments/testing";
  import { CommentCard, CommentCardComposer, CommentPanel } from "../../.generated/svelte/components/vitehub/comments/index.ts";

  const ana: CommentUser = { id: "ana", name: "Ana Ruiz", username: "ana" };
  const ben: CommentUser = { id: "ben", name: "Ben Okafor", username: "ben" };
  const people = [ana, ben];
  const subject = { kind: "page", id: "/" } as const;
  const sources = [{ id: "web", label: "Web" }, { id: "mail", label: "Mail" }];
  const anchor = { attach: "pin" as const, rect: { left: 40, top: 40, right: 64, bottom: 64 } };

  function message(id: string, threadId: string, body: string, author: CommentUser, createdAt: number): CommentMessage {
    return { attachments: [], author, body, createdAt, id, mentions: [], threadId };
  }

  function thread(id: string, n: number, messages: CommentMessage[], status: CommentStatus): CommentThreadModel {
    return { anchor: { kind: "page" }, author: messages[0]!.author, createdAt: messages[0]!.createdAt, id, messages, n, scope: "page", status, subject, updatedAt: messages.at(-1)!.createdAt, ...(status === "resolved" ? { resolvedBy: ben } : {}) };
  }

  const threads = [
    thread("thread-1", 1, [message("message-1", "thread-1", "Check the price on this page.", ana, 1_700_000_000_000)], "open"),
    thread("thread-2", 2, [message("message-2", "thread-2", "The hero image is too dark.", ben, 1_700_000_060_000)], "open"),
    thread("thread-3", 3, [message("message-3", "thread-3", "The footer link is fixed.", ben, 1_700_000_120_000)], "resolved"),
  ];
  let ids = 0;
  crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
  const client = createCommentsClient({ transport: createMemoryTransport({ now: () => 1_700_000_300_000, threads, user: ana, users: people }), user: ana });
  let grouped = $state(false);
  let current = $state({ ...subject, id: "/" });

  let selected = $state<string | null>(null);
  let status = $state<CommentStatus>("open");
  let active = $state<string[]>(["web", "mail"]);
  let picked = $state("none");
  let wide = $state(false);
  let card = $state(false);
  let log = $state("Nothing yet.");
  let failNext = false;
  let composer = $state<ReturnType<typeof CommentCardComposer>>();

  function submit(sent: { body: string }) {
    if (failNext) {
      failNext = false;
      composer?.fail("The server refused the comment.", sent.body);
      return;
    }
    log = `Sent: ${sent.body}`;
    card = false;
  }

  function close(reason: string) {
    log = reason;
    card = false;
  }
</script>

<div data-slot="example-comments-panel" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 28rem">
  <div>
    <button type="button" onclick={() => (grouped = !grouped)}>Group comments</button>
    <button type="button" onclick={() => (card = true)}>New comment</button>
    <button type="button" onclick={() => { failNext = true; }}>Fail next send</button>
    <button type="button" onclick={() => (current = { ...subject, id: current.id === "/" ? "/next" : "/" })}>Switch page</button>
  </div>
  <p data-slot="example-comments-panel-log" role="status">{log}</p>
  <p data-slot="example-comments-panel-state">{`thread ${selected ?? "none"}, status ${status}, sources ${active.join(",") || "none"}, picked ${picked}`}</p>
  {#if card}
    <CommentCard kind={wide ? "thread" : "composer"} inset={wide ? { left: 140 } : undefined} style="z-index: 101" onkeydown={event => { if (event.key === "F2") wide = !wide; }} {anchor} onClose={() => close("Closed.")}>
      <CommentCardComposer bind:this={composer} {people} user={ana} onSubmit={submit} onCancel={() => close("Cancelled.")} />
    </CommentCard>
  {/if}
  <div data-slot="example-comments-panel-panel" style="height: 24rem; display: flex">
    {#snippet options()}<span>Options</span>{/snippet}
    {#snippet heading({ group, threads }: { group: string; threads: CommentThreadModel[] })}<span>{`${group} (${threads.length})`}</span>{/snippet}
    <CommentPanel inline={grouped} group={grouped ? item => item.author.name : undefined} list-actions={options} group-header={heading} {client} subject={current} bind:thread={selected} bind:status bind:activeSources={active} {people} {sources} onSelect={(item) => (picked = item.id)} />
  </div>
</div>
