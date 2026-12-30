<script lang="ts">
  import FileText from "@lucide/svelte/icons/file-text";
  import GitCompare from "@lucide/svelte/icons/git-compare";
  import { AgentSession, AgentSessionDetailsRow, AgentSessionDetailsSection, AgentSessionTimeline } from "../../.generated/svelte/components/vitehub/agent-session/index.ts";
  import type { AgentSessionItem, AgentSessionSurface, AgentSessionWorkDetailScope } from "../../.generated/svelte/components/vitehub/agent-session/index.ts";

  const frame = "height: 28rem";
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
  let turn = $state(0);
  let mounted = $state(0);
  let changes = $state(0);
  let storage = $state("agent-session-states-a");
  let open = $state(false);
  let picked = $state<string | null>(null);
  let refusing = $state(false);
  let requests = $state(0);
  const detailCalls = ((globalThis as { detailCalls?: string[] }).detailCalls ??= []);

  function panelAsked(next: boolean) {
    requests += 1;
    if (!refusing) open = next;
  }
  function surfaceAsked(next: string | null) {
    requests += 1;
    if (!refusing) picked = next;
  }
  function custom(entry: { id: string }) {
    detailCalls.push(entry.id);
    return entry.id === "e1";
  }
</script>

{#snippet surfaceLabel({ surface }: { surface: AgentSessionSurface })}
  <p data-slot="example-surface">{surface.label}</p>
{/snippet}
{#snippet surfaceFallback({ surface }: { surface: AgentSessionSurface })}
  <p data-slot="example-surface">{surface.label} fallback</p>
{/snippet}
{#snippet files()}
  <p data-slot="example-files">Files own slot</p>
{/snippet}
{#snippet heading()}
  <h2 data-slot="example-heading">Custom heading</h2>
{/snippet}
{#snippet actions()}
  <button type="button" data-slot="example-action">Share</button>
{/snippet}
{#snippet status()}
  <em data-slot="example-value">All good</em>
{/snippet}
{#snippet details()}
  <AgentSessionDetailsSection title="Custom section">
    <AgentSessionDetailsRow label="Status" tone="success" value={status} />
  </AgentSessionDetailsSection>
{/snippet}
{#snippet storageValue()}
  <em data-slot="example-storage-value">{storage}</em>
{/snippet}
{#snippet storageDetails()}
  <AgentSessionDetailsSection title="Storage details">
    <AgentSessionDetailsRow label="Key" value={storageValue} />
  </AgentSessionDetailsSection>
{/snippet}
{#snippet asked({ item }: { item: Extract<AgentSessionItem, { type: "user" }> })}
  <p data-slot="example-user">Asked: {item.text}</p>
{/snippet}
{#snippet said({ item }: { item: Extract<AgentSessionItem, { type: "assistant" }> })}
  <p data-slot="example-assistant">Said: {item.text}</p>
{/snippet}
{#snippet broke({ item }: { item: Extract<AgentSessionItem, { type: "divider" }> })}
  <p data-slot="example-divider">Break: {item.label}</p>
{/snippet}
{#snippet worked({ item }: { item: Extract<AgentSessionItem, { type: "work" }> })}
  <p data-slot="example-work">Worked: {item.entries.length}</p>
{/snippet}
{#snippet entryDetail({ entry }: AgentSessionWorkDetailScope)}
  {#if custom(entry)}<p data-slot="example-entry-detail">Custom {entry.detail}</p>{/if}
{/snippet}
{#snippet ownBody()}
  <p data-slot="example-body-text">Own body</p>
{/snippet}

<div data-slot="example-agent-session-states">
  <div data-slot="example-live">
    <button type="button" data-slot="example-advance" onclick={() => (turn = Math.min(turn + 1, turns.length - 1))}>Advance</button>
    <p data-slot="example-live-log">{`Turn ${turn}`}</p>
    <div style={frame}>
      <AgentSession title="Live session" defaultDetailsClosed>
        <AgentSessionTimeline items={turns[turn]!} />
      </AgentSession>
    </div>
  </div>
  <div data-slot="example-panel">
    <button type="button" data-slot="example-remount" onclick={() => (mounted += 1)}>Remount</button>
    <p data-slot="example-panel-log">{`Panel changes ${changes}`}</p>
    <div style={frame}>
      {#key mounted}
        <AgentSession title="Panel session" {surfaces} storageKey="agent-session-states-panel" onPanelOpenChange={() => (changes += 1)} renderSurface={surfaceLabel}>
          <AgentSessionTimeline items={hello} />
        </AgentSession>
      {/key}
    </div>
  </div>
  <div data-slot="example-storage">
    <button type="button" data-slot="example-switch" onclick={() => (storage = storage.endsWith("a") ? "agent-session-states-b" : "agent-session-states-c")}>Switch</button>
    <p data-slot="example-storage-log">{`Key ${storage.slice(-1)}`}</p>
    <div style={frame}>
      <AgentSession title="Storage session" storageKey={storage} defaultDetailsClosed details={storageDetails}>
        <AgentSessionTimeline items={hello} />
      </AgentSession>
    </div>
  </div>
  <div data-slot="example-controlled">
    <button type="button" data-slot="example-refuse" onclick={() => (refusing = !refusing)}>{refusing ? "Accept changes" : "Refuse changes"}</button>
    <button type="button" data-slot="example-pick" onclick={() => { open = true; picked = "changes"; }}>Pick changes</button>
    <p data-slot="example-controlled-log">{`${open ? "Panel open" : "Panel closed"}, surface ${picked ?? "none"}, asked ${requests}`}</p>
    <div style={frame}>
      <AgentSession title="Controlled session" {surfaces} bind:panelOpen={() => open, panelAsked} bind:surface={() => picked, surfaceAsked} renderSurface={surfaceLabel}>
        <AgentSessionTimeline items={hello} />
      </AgentSession>
    </div>
  </div>
  <div data-slot="example-slots" style={frame}>
    <AgentSession title="Slots session" provider="codex" {surfaces} defaultPanelOpen defaultSurface="files" {heading} {actions} {details} surface-files={files} renderSurface={surfaceFallback}>
      <AgentSessionTimeline items={slotted} item-user={asked} item-assistant={said} item-divider={broke} item-work={worked} />
    </AgentSession>
  </div>
  <div data-slot="example-detail" style={frame}>
    <AgentSession title="Detail session" defaultDetailsClosed>
      <AgentSessionTimeline items={detailed} work-detail={entryDetail} />
    </AgentSession>
  </div>
  <div data-slot="example-body" style={frame}>
    <AgentSession title="Body session" defaultDetailsClosed body={ownBody} />
  </div>
</div>
