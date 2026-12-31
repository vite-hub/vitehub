import { createCommentsClient, type CommentMessage, type CommentThread as CommentThreadModel, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { useRef, useState } from "react";
import { CommentsProvider, CommentThread, useComments } from "../../.generated/react/components/vitehub/comments/index.ts";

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

export function CommentsThreadExample() {
  const comments = useComments({ client, hotkey: false, subject });
  const [open, setOpen] = useState(() => thread("thread-1", 1, [
    message("message-1", "thread-1", "Check the price on this page.", ana, 1_700_000_000_000),
    message("message-2", "thread-1", "It still says 12 euros.", ben, 1_700_000_060_000),
  ], "open"));
  const [resolved, setResolved] = useState<CommentThreadModel | undefined>(() => thread("thread-2", 2, [message("message-3", "thread-2", "The footer link is fixed.", ana, 1_700_000_120_000)], "resolved"));
  const [log, setLog] = useState("Nothing yet.");
  const [calls, setCalls] = useState(0);
  const [closes, setCloses] = useState(0);
  const failNext = useRef(false);
  const hold = useRef(false);
  const broken = useRef(false);
  const sent = useRef(0);
  const release = useRef<(() => void) | undefined>(undefined);

  async function users(query: string) {
    if (broken.current) throw new Error("The lookup is down.");
    return [ben, cy].filter(person => person.name?.toLowerCase().includes(query.toLowerCase()) || person.username?.includes(query.toLowerCase()));
  }

  async function reply(body: string, mentions: string[]) {
    setCalls(count => count + 1);
    if (hold.current) await new Promise<void>(done => { release.current = done; });
    if (failNext.current) {
      failNext.current = false;
      throw new Error("The server refused the reply.");
    }
    sent.current++;
    const next = { ...message(`message-${3 + sent.current}`, open.id, body, ana, 1_700_000_200_000 + sent.current * 60_000), mentionNames: Object.fromEntries(mentions.map(id => [id, people.find(person => person.id === id)?.name ?? id])), mentions };
    setOpen(current => ({ ...current, messages: [...current.messages, next], updatedAt: next.createdAt }));
    setLog(`Replied: ${body}`);
  }

  function edit(messageId: string, body: string, mentions: string[]) {
    setOpen(current => ({ ...current, messages: current.messages.map(item => item.id === messageId ? { ...item, body, editedAt: 1_700_000_900_000, mentions } : item) }));
    setLog(`Edited: ${body}`);
  }

  function remove(messageId: string) {
    if (resolved?.messages.some(item => item.id === messageId)) setResolved(undefined);
    setLog(`Deleted: ${messageId}`);
  }

  function resolve() {
    setOpen(current => ({ ...current, resolvedBy: ben, status: "resolved" }));
    setLog("Resolved.");
  }

  function reopen() {
    setOpen(current => ({ ...current, resolvedBy: undefined, status: "open" }));
    setLog("Reopened.");
  }

  function unhold() {
    release.current?.();
    release.current = undefined;
    hold.current = false;
  }

  return (
    <CommentsProvider value={comments}>
      <div data-slot="example-comments-thread" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "28rem" }}>
        <div>
          <button type="button" onClick={() => { failNext.current = true; }}>Fail next send</button>
          <button type="button" onClick={() => { hold.current = true; }}>Hold sends</button>
          <button type="button" onClick={unhold}>Release send</button>
          <button type="button" onClick={() => { broken.current = true; }}>Break lookup</button>
          <button type="button" onClick={() => { broken.current = false; }}>Fix lookup</button>
        </div>
        <p data-slot="example-comments-thread-log" role="status">{log}</p>
        <p data-slot="example-comments-thread-calls">{`calls ${calls}, closes ${closes}`}</p>
        <div data-slot="example-comments-thread-open">
          <CommentThread thread={open} user={ana} people={people} users={users} onReply={reply} onEdit={edit} onDelete={remove} onResolve={resolve} onReopen={reopen} onClose={() => setCloses(count => count + 1)} />
        </div>
        {resolved ? (
          <div data-slot="example-comments-thread-resolved">
            <CommentThread thread={resolved} user={ana} people={people} users={users} dismissible={false} onReply={reply} onEdit={edit} onDelete={remove} />
          </div>
        ) : null}
      </div>
    </CommentsProvider>
  );
}
