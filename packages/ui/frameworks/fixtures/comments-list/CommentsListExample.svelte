<script lang="ts">
  import { createCommentsClient } from "@vite-hub/comments/client";
  import type { CommentMessage, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
  import { createMemoryTransport } from "@vite-hub/comments/testing";
  import Hint from "./Hint.svelte";
  import { CommentComposer, CommentList, CommentPin, CommentSelectionBar, CommentThread, CommentToolbar, CommentTrigger, provideComments, useComments } from "../../.generated/svelte/components/vitehub/comments/index.ts";

  const ana: CommentUser = { id: "ana", name: "Ana Ruiz", username: "ana" };
  const ben: CommentUser = { id: "ben", name: "Ben Okafor", username: "ben" };
  const people = [ana, ben];
  const avatars = [{ id: "ana", name: "Ana Ruiz" }, { id: "ben", name: "Ben Okafor" }];
  const subject = { kind: "page", id: "/" } as const;

  function message(id: string, threadId: string, body: string, author: CommentUser, createdAt: number, attachments: string[] = []): CommentMessage {
    return { attachments, author, body, createdAt, id, mentions: [], threadId };
  }

  function thread(id: string, n: number, messages: CommentMessage[], status: "open" | "resolved"): CommentThreadModel {
    return { anchor: { kind: "page" }, author: messages[0]!.author, createdAt: messages[0]!.createdAt, id, messages, n, scope: "page", status, subject, updatedAt: messages.at(-1)!.createdAt, ...(status === "resolved" ? { resolvedBy: ben } : {}) };
  }

  const threads = [
    thread("thread-1", 1, [message("message-1", "thread-1", "Check the price on this page.", ana, 1_700_000_000_000)], "open"),
    thread("thread-2", 2, [message("message-2", "thread-2", "The hero image is too dark.", ben, 1_700_000_060_000)], "open"),
    thread("thread-3", 3, [message("message-3", "thread-3", "The footer link is fixed.", ben, 1_700_000_120_000)], "resolved"),
  ];

  const client = createCommentsClient({ transport: createMemoryTransport({ threads, user: ana, users: people }), user: ana });
  const comments = useComments({ client, hotkey: false, subject });
  provideComments(comments);

  let log = $state("Nothing yet.");
  let reply = $state.raw(thread("thread-4", 4, [message("message-4", "thread-4", "See the screenshots.", ben, 1_700_000_180_000)], "open"));

  const attachmentUrl = (key: string) => ({ name: key, type: "image/png", url: `/pictures/${key}` });
  let pinHover = $state("idle");
  let hovers = 0;
  function hovered() {
    hovers += 1;
    pinHover = `hovered ${hovers}`;
  }
</script>

<div data-slot="example-comments-list" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
  <p data-slot="example-comments-list-state" role="status">{`open ${comments.openId ?? "none"}, mode ${comments.active ? "on" : "off"}, list ${comments.listOpen ? "open" : "closed"}`}</p>
  <p data-slot="example-comments-list-log" role="status">{log}</p>
  <CommentToolbar people={avatars} />
  <CommentList />
  <div data-slot="example-comments-list-preview" style="pointer-events: none">
    <CommentList>{#snippet preview({ thread, text })}<em data-slot="example-preview">#{thread.n} {text}</em>{/snippet}</CommentList>
  </div>
  <div data-slot="example-comments-list-row" style="pointer-events: none">
    <CommentList>{#snippet row({ thread, text })}<span data-slot="example-row">{thread.id}: {text}</span>{/snippet}</CommentList>
  </div>
  <div data-slot="example-comments-list-parts" style="display: flex; gap: 0.5rem; align-items: center">
    <CommentPin number={1} author={ana} excerpt="Check the price" active={comments.openId === "thread-1"} onSelect={() => comments.open("thread-1", { scroll: false })} onHover={hovered} onLeave={() => (pinHover = "left")} />
    <span data-slot="example-comments-list-pin">{pinHover}</span>
    <CommentTrigger count={2} unseen={1} onclick={() => (log = "Trigger pressed.")}>{#snippet countBadge({ count })}<span data-slot="comment-count" data-example="">{count} open</span>{/snippet}</CommentTrigger>
    <CommentSelectionBar suggest tooltip={Hint} onComment={() => (log = "Comment on the selection.")} onSuggest={() => (log = "Suggest on the selection.")} />
  </div>
  <div data-slot="example-comments-list-composer">
    <CommentComposer user={ana} {people} accept="image/*" onSubmit={(sent) => { log = `Sent: ${sent.body}, ${sent.files.length} files`; }} />
  </div>
  <button type="button" onclick={() => { reply = { ...reply, messages: [message("message-4", "thread-4", "See the screenshots.", ben, 1_700_000_180_000, ["one.png", "two.png"])] }; }}>Add reply pictures</button>
  <div data-slot="example-comments-list-thread">
    <CommentThread thread={reply} user={ana} {people} {attachmentUrl} onReply={() => { log = "Replied."; }} />
  </div>
</div>
