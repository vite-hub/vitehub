<script lang="ts">
  import { createCommentsClient } from "@vite-hub/comments/client";
  import type { CommentMessage, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
  import { createMemoryTransport } from "@vite-hub/comments/testing";
  import { CommentThread, provideComments, useComments } from "../../.generated/svelte/components/vitehub/comments/index.ts";

  const ana: CommentUser = { id: "ana", name: "Ana Ruiz", username: "ana" };
  const ben: CommentUser = { id: "ben", name: "Ben Okafor", username: "ben" };
  const cy: CommentUser = { id: "cy", name: "Cy Lindqvist", username: "cy" };
  const subject = { kind: "page", id: "/" } as const;
  const people = [ana, ben, cy];

  function message(id: string, threadId: string, body: string, author: CommentUser, createdAt: number): CommentMessage {
    return { attachments: [], author, body, createdAt, id, mentions: [], threadId };
  }

  function thread(id: string, n: number, messages: CommentMessage[], status: "open" | "resolved"): CommentThreadModel {
    return { anchor: { kind: "page" }, author: messages[0]!.author, createdAt: messages[0]!.createdAt, id, messages, n, scope: "page", status, subject, updatedAt: messages.at(-1)!.createdAt, ...(status === "resolved" ? { resolvedBy: ben } : {}) };
  }

  const client = createCommentsClient({ transport: createMemoryTransport({ threads: [], user: ana, users: [ana, ben, cy] }), user: ana });
  provideComments(useComments({ client, hotkey: false, subject }));

  let open = $state.raw(thread("thread-1", 1, [
    message("message-1", "thread-1", "Check the price on this page.", ana, 1_700_000_000_000),
    message("message-2", "thread-1", "It still says 12 euros.", ben, 1_700_000_060_000),
  ], "open"));
  let resolved = $state.raw<CommentThreadModel | undefined>(thread("thread-2", 2, [message("message-3", "thread-2", "The footer link is fixed.", ana, 1_700_000_120_000)], "resolved"));
  let log = $state("Nothing yet.");
  let calls = $state(0);
  let closes = $state(0);
  let failNext = false;
  let hold = false;
  let broken = false;
  let sent = 0;
  let release: (() => void) | undefined;

  async function users(query: string) {
    if (broken) throw new Error("The lookup is down.");
    return [ben, cy].filter((person) => person.name?.toLowerCase().includes(query.toLowerCase()) || person.username?.includes(query.toLowerCase()));
  }

  async function reply(body: string, mentions: string[]) {
    calls += 1;
    if (hold) await new Promise<void>((done) => { release = done; });
    if (failNext) {
      failNext = false;
      throw new Error("The server refused the reply.");
    }
    sent++;
    const next = { ...message(`message-${3 + sent}`, open.id, body, ana, 1_700_000_200_000 + sent * 60_000), mentionNames: Object.fromEntries(mentions.map((id) => [id, people.find((person) => person.id === id)?.name ?? id])), mentions };
    open = { ...open, messages: [...open.messages, next], updatedAt: next.createdAt };
    log = `Replied: ${body}`;
  }

  function edit(messageId: string, body: string, mentions: string[]) {
    open = { ...open, messages: open.messages.map((item) => item.id === messageId ? { ...item, body, editedAt: 1_700_000_900_000, mentions } : item) };
    log = `Edited: ${body}`;
  }

  function remove(messageId: string) {
    if (resolved?.messages.some((item) => item.id === messageId)) resolved = undefined;
    log = `Deleted: ${messageId}`;
  }

  function resolve() {
    open = { ...open, resolvedBy: ben, status: "resolved" };
    log = "Resolved.";
  }

  function reopen() {
    open = { ...open, resolvedBy: undefined, status: "open" };
    log = "Reopened.";
  }

  function unhold() {
    release?.();
    release = undefined;
    hold = false;
  }
</script>

<div data-slot="example-comments-thread" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 28rem">
  <div>
    <button type="button" onclick={() => { failNext = true; }}>Fail next send</button>
    <button type="button" onclick={() => { hold = true; }}>Hold sends</button>
    <button type="button" onclick={unhold}>Release send</button>
    <button type="button" onclick={() => { broken = true; }}>Break lookup</button>
    <button type="button" onclick={() => { broken = false; }}>Fix lookup</button>
  </div>
  <p data-slot="example-comments-thread-log" role="status">{log}</p>
  <p data-slot="example-comments-thread-calls">{`calls ${calls}, closes ${closes}`}</p>
  <div data-slot="example-comments-thread-open">
    <CommentThread thread={open} user={ana} {people} {users} onReply={reply} onEdit={edit} onDelete={remove} onResolve={resolve} onReopen={reopen} onClose={() => (closes += 1)} />
  </div>
  {#if resolved}
    <div data-slot="example-comments-thread-resolved">
      <CommentThread thread={resolved} user={ana} {people} {users} dismissible={false} onReply={reply} onEdit={edit} onDelete={remove} />
    </div>
  {/if}
</div>
