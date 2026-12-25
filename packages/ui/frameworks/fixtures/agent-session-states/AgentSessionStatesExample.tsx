import { FileText, GitCompare } from "lucide-react";
import { useState } from "react";
import { AgentSession, AgentSessionDetailsRow, AgentSessionDetailsSection, AgentSessionTimeline } from "../../.generated/react/components/vitehub/agent-session/index.ts";
import type { AgentSessionItem, AgentSessionSurface } from "../../.generated/react/components/vitehub/agent-session/index.ts";

const frame = { height: "28rem" } as const;
const surfaces: AgentSessionSurface[] = [
  { id: "files", label: "Files", icon: FileText, shortcut: "f" },
  { id: "changes", label: "Changes", icon: GitCompare, shortcut: "c" },
];
const longText = "Please review the whole change before it ships. ".repeat(24);
const read = { id: "e1", kind: "read", label: "Read", preview: "app/pages/index.vue" } as const;
const turns: AgentSessionItem[][] = [
  [
    { type: "user", id: "u1", text: longText },
    { type: "work", id: "w1", entries: [{ ...read, status: "running" }] },
    { type: "assistant", id: "a1", text: "Looking at the page." },
  ],
  [
    { type: "user", id: "u1", text: longText },
    { type: "work", id: "w1", entries: [{ ...read, status: "done" }, { id: "e2", kind: "edit", label: "Edited", preview: "app/pages/index.vue", status: "running" }] },
    { type: "assistant", id: "a1", text: "Looking at the page.\n\nThe footer goes below the main block." },
  ],
  [
    { type: "user", id: "u1", text: longText },
    { type: "work", id: "w1", entries: [{ ...read, status: "done" }, { id: "e2", kind: "edit", label: "Edited", preview: "app/pages/index.vue", trailing: "+8 −0", status: "done" }] },
    { type: "assistant", id: "a1", text: "Looking at the page.\n\nThe footer goes below the main block." },
    { type: "assistant", id: "a2", text: "Done." },
  ],
];
const hello: AgentSessionItem[] = [{ type: "user", id: "u1", text: "Hello" }];
const slotted: AgentSessionItem[] = [
  { type: "user", id: "u1", text: "Add a footer." },
  { type: "divider", id: "d1", label: "Later" },
  { type: "work", id: "w1", entries: [{ id: "e1", kind: "command", label: "Ran", preview: "pnpm test", detail: "ok" }] },
  { type: "assistant", id: "a1", text: "Done." },
];
const detailed: AgentSessionItem[] = [
  {
    type: "work",
    id: "w2",
    defaultOpen: true,
    entries: [
      { id: "e1", kind: "command", label: "Ran", preview: "pnpm test", detail: "plain one" },
      { id: "e2", kind: "command", label: "Ran", preview: "pnpm lint", detail: "plain two" },
    ],
  },
];

const detailCalls = ((globalThis as { detailCalls?: string[] }).detailCalls ??= []);
function custom(entry: { id: string }) {
  detailCalls.push(entry.id);
  return entry.id === "e1";
}

export function AgentSessionStatesExample() {
  const [turn, setTurn] = useState(0);
  const [mounted, setMounted] = useState(0);
  const [changes, setChanges] = useState(0);
  const [storage, setStorage] = useState("agent-session-states-a");
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [refusing, setRefusing] = useState(false);
  const [asked, setAsked] = useState(0);
  return (
    <div data-slot="example-agent-session-states">
      <div data-slot="example-live">
        <button type="button" data-slot="example-advance" onClick={() => setTurn(Math.min(turn + 1, turns.length - 1))}>Advance</button>
        <p data-slot="example-live-log">{`Turn ${turn}`}</p>
        <div style={frame}>
          <AgentSession title="Live session" defaultDetailsClosed>
            <AgentSessionTimeline items={turns[turn]!} />
          </AgentSession>
        </div>
      </div>
      <div data-slot="example-panel">
        <button type="button" data-slot="example-remount" onClick={() => setMounted(mounted + 1)}>Remount</button>
        <p data-slot="example-panel-log">{`Panel changes ${changes}`}</p>
        <div style={frame}>
          <AgentSession key={mounted} title="Panel session" surfaces={surfaces} storageKey="agent-session-states-panel" onPanelOpenChange={() => setChanges(count => count + 1)} renderSurface={({ surface }) => <p data-slot="example-surface">{surface.label}</p>}>
            <AgentSessionTimeline items={hello} />
          </AgentSession>
        </div>
      </div>
      <div data-slot="example-storage">
        <button type="button" data-slot="example-switch" onClick={() => setStorage(storage.endsWith("a") ? "agent-session-states-b" : "agent-session-states-c")}>Switch</button>
        <p data-slot="example-storage-log">{`Key ${storage.slice(-1)}`}</p>
        <div style={frame}>
          <AgentSession
            title="Storage session"
            storageKey={storage}
            defaultDetailsClosed
            details={(
              <AgentSessionDetailsSection title="Storage details">
                <AgentSessionDetailsRow label="Key" value={<em data-slot="example-storage-value">{storage}</em>} />
              </AgentSessionDetailsSection>
            )}
          >
            <AgentSessionTimeline items={hello} />
          </AgentSession>
        </div>
      </div>
      <div data-slot="example-controlled">
        <button type="button" data-slot="example-refuse" onClick={() => setRefusing(!refusing)}>{refusing ? "Accept changes" : "Refuse changes"}</button>
        <button type="button" data-slot="example-pick" onClick={() => { setOpen(true); setPicked("changes"); }}>Pick changes</button>
        <p data-slot="example-controlled-log">{`${open ? "Panel open" : "Panel closed"}, surface ${picked ?? "none"}, asked ${asked}`}</p>
        <div style={frame}>
          <AgentSession
            title="Controlled session"
            surfaces={surfaces}
            panelOpen={open}
            surface={picked}
            onPanelOpenChange={(next) => { setAsked(count => count + 1); if (!refusing) setOpen(next); }}
            onSurfaceChange={(next) => { setAsked(count => count + 1); if (!refusing) setPicked(next); }}
            renderSurface={({ surface }) => <p data-slot="example-surface">{surface.label}</p>}
          >
            <AgentSessionTimeline items={hello} />
          </AgentSession>
        </div>
      </div>
      <div data-slot="example-slots" style={frame}>
        <AgentSession
          title="Slots session"
          provider="codex"
          surfaces={surfaces}
          defaultPanelOpen
          defaultSurface="files"
          heading={<h2 data-slot="example-heading">Custom heading</h2>}
          actions={<button type="button" data-slot="example-action">Share</button>}
          details={(
            <AgentSessionDetailsSection title="Custom section">
              <AgentSessionDetailsRow label="Status" tone="success" value={<em data-slot="example-value">All good</em>} />
            </AgentSessionDetailsSection>
          )}
          surface-files={<p data-slot="example-files">Files own slot</p>}
          renderSurface={({ surface }) => <p data-slot="example-surface">{`${surface.label} fallback`}</p>}
        >
          <AgentSessionTimeline
            items={slotted}
            item-user={({ item }) => <p data-slot="example-user">{`Asked: ${item.text}`}</p>}
            item-assistant={({ item }) => <p data-slot="example-assistant">{`Said: ${item.text}`}</p>}
            item-divider={({ item }) => <p data-slot="example-divider">{`Break: ${item.label}`}</p>}
            item-work={({ item }) => <p data-slot="example-work">{`Worked: ${item.entries.length}`}</p>}
          />
        </AgentSession>
      </div>
      <div data-slot="example-detail" style={frame}>
        <AgentSession title="Detail session" defaultDetailsClosed>
          <AgentSessionTimeline items={detailed} work-detail={({ entry }) => (custom(entry) ? <p data-slot="example-entry-detail">{`Custom ${entry.detail}`}</p> : null)} />
        </AgentSession>
      </div>
      <div data-slot="example-body" style={frame}>
        <AgentSession title="Body session" defaultDetailsClosed body={<p data-slot="example-body-text">Own body</p>} />
      </div>
    </div>
  );
}
