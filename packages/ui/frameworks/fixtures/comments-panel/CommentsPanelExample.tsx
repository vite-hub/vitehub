import { createCommentsClient, type CommentMessage, type CommentStatus, type CommentThread as CommentThreadModel, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { useRef, useState } from "react";
import { CommentCard, CommentCardComposer, type CommentCardComposerHandle, CommentPanel } from "../../.generated/react/components/vitehub/comments/index.ts";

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

export function CommentsPanelExample() {
  const [grouped, setGrouped] = useState(false);
  const [current, setCurrent] = useState({ ...subject, id: "/" });
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<CommentStatus>("open");
  const [active, setActive] = useState<string[]>(["web", "mail"]);
  const [picked, setPicked] = useState("none");
  const [wide, setWide] = useState(false);
  const [card, setCard] = useState(false);
  const [log, setLog] = useState("Nothing yet.");
  const failNext = useRef(false);
  const composer = useRef<CommentCardComposerHandle>(null);

  function submit(sent: { body: string }) {
    if (failNext.current) {
      failNext.current = false;
      composer.current?.fail("The server refused the comment.", sent.body);
      return;
    }
    setLog(`Sent: ${sent.body}`);
    setCard(false);
  }

  function close(reason: string) {
    setLog(reason);
    setCard(false);
  }

  return (
    <div data-slot="example-comments-panel" style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "28rem" }}>
      <div>
        <button type="button" onClick={() => setGrouped(!grouped)}>Group comments</button>
        <button type="button" onClick={() => setCard(true)}>New comment</button>
        <button type="button" onClick={() => { failNext.current = true; }}>Fail next send</button>
        <button type="button" onClick={() => setCurrent({ ...subject, id: current.id === "/" ? "/next" : "/" })}>Switch page</button>
      </div>
      <p data-slot="example-comments-panel-log" role="status">{log}</p>
      <p data-slot="example-comments-panel-state">{`thread ${selected ?? "none"}, status ${status}, sources ${active.join(",") || "none"}, picked ${picked}`}</p>
      {card ? (
        <CommentCard kind={wide ? "thread" : "composer"} inset={wide ? { left: 140 } : undefined} style={{ zIndex: 101 }} onKeyDown={event => { if (event.key === "F2") setWide(!wide); }} anchor={{ ...anchor }} onClose={() => close("Closed.")}>
          <CommentCardComposer ref={composer} people={people} user={ana} onSubmit={submit} onCancel={() => close("Cancelled.")} />
        </CommentCard>
      ) : null}
      <div data-slot="example-comments-panel-panel" style={{ height: "24rem", display: "flex" }}>
        <CommentPanel inline={grouped} group={grouped ? item => item.author.name : undefined} list-actions={<span>Options</span>} group-header={({ group, threads }) => <span>{`${group} (${threads.length})`}</span>} client={client} subject={current} thread={selected} onThreadChange={setSelected} status={status} onStatusChange={setStatus} activeSources={active} onActiveSourcesChange={setActive} people={people} sources={sources} onSelect={item => setPicked(item.id)} />
      </div>
    </div>
  );
}
