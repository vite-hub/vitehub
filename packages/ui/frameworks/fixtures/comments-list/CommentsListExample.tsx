import { createCommentsClient, type CommentMessage, type CommentThread as CommentThreadModel, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { useState } from "react";
import type { ReactNode } from "react";
import { CommentComposer, CommentList, CommentPin, CommentSelectionBar, CommentsProvider, CommentThread, CommentToolbar, CommentTrigger, useComments } from "../../.generated/react/components/vitehub/comments/index.ts";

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
const attachmentUrl = (key: string) => ({ name: key, type: "image/png", url: `/pictures/${key}` });

function Hint({ side, hint, shortcut, children }: { side: string; hint: string; shortcut: string; children: ReactNode }) {
  return <span data-shortcut={shortcut} data-side={side} data-slot="example-hint" title={hint}>{children}</span>;
}

export function CommentsListExample() {
  const comments = useComments({ client, hotkey: false, subject });
  const [log, setLog] = useState("Nothing yet.");
  const [pinHover, setPinHover] = useState({ hovers: 0, text: "idle" });
  const [reply, setReply] = useState(() => thread("thread-4", 4, [message("message-4", "thread-4", "See the screenshots.", ben, 1_700_000_180_000)], "open"));

  return (
    <CommentsProvider value={comments}>
      <div data-slot="example-comments-list" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "32rem" }}>
        <p data-slot="example-comments-list-state" role="status">{`open ${comments.openId ?? "none"}, mode ${comments.active ? "on" : "off"}, list ${comments.listOpen ? "open" : "closed"}`}</p>
        <p data-slot="example-comments-list-log" role="status">{log}</p>
        <CommentToolbar people={avatars} />
        <CommentList />
        <div data-slot="example-comments-list-preview" style={{ pointerEvents: "none" }}>
          <CommentList preview={({ thread, text }) => <em data-slot="example-preview">{`#${thread.n} ${text}`}</em>} />
        </div>
        <div data-slot="example-comments-list-row" style={{ pointerEvents: "none" }}>
          <CommentList row={({ thread, text }) => <span data-slot="example-row">{`${thread.id}: ${text}`}</span>} />
        </div>
        <div data-slot="example-comments-list-parts" style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
          <CommentPin number={1} author={ana} excerpt="Check the price" active={comments.openId === "thread-1"} onSelect={() => comments.open("thread-1", { scroll: false })} onHover={() => setPinHover(({ hovers }) => ({ hovers: hovers + 1, text: `hovered ${hovers + 1}` }))} onLeave={() => setPinHover(({ hovers }) => ({ hovers, text: "left" }))} />
          <span data-slot="example-comments-list-pin">{pinHover.text}</span>
          <CommentTrigger count={2} countBadge={({ count }) => <span data-example="" data-slot="comment-count">{`${count} open`}</span>} onClick={() => setLog("Trigger pressed.")} unseen={1} />
          <CommentSelectionBar suggest tooltip={Hint} onComment={() => setLog("Comment on the selection.")} onSuggest={() => setLog("Suggest on the selection.")} />
        </div>
        <div data-slot="example-comments-list-composer">
          <CommentComposer user={ana} people={people} accept="image/*" onSubmit={(sent) => setLog(`Sent: ${sent.body}, ${sent.files.length} files`)} />
        </div>
        <button type="button" onClick={() => setReply((current) => ({ ...current, messages: [message("message-4", "thread-4", "See the screenshots.", ben, 1_700_000_180_000, ["one.png", "two.png"])] }))}>Add reply pictures</button>
        <div data-slot="example-comments-list-thread">
          <CommentThread thread={reply} user={ana} people={people} attachmentUrl={attachmentUrl} onReply={() => setLog("Replied.")} />
        </div>
      </div>
    </CommentsProvider>
  );
}
