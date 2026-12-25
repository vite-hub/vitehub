<script setup lang="ts">
import { FileText, GitCompare } from "@lucide/vue";
import { computed, ref } from "vue";
import { AgentSession, AgentSessionDetailsRow, AgentSessionDetailsSection, AgentSessionTimeline } from "../../../registry/agent-session/index.ts";
import type { AgentSessionItem, AgentSessionSurface } from "../../../registry/agent-session/index.ts";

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
const turn = ref(0);
const live = ref<AgentSessionItem[]>(turns[0]!);
function advance() {
  turn.value = Math.min(turn.value + 1, turns.length - 1);
  live.value = turns[turn.value]!;
}

const mounted = ref(0);
const changes = ref(0);
const storage = ref("agent-session-states-a");

const open = ref(false);
const picked = ref<string | null>(null);
const refusing = ref(false);
const asked = ref(0);
function panelAsked(next: boolean) {
  asked.value += 1;
  if (!refusing.value) open.value = next;
}
function surfaceAsked(next: string | null) {
  asked.value += 1;
  if (!refusing.value) picked.value = next;
}
const controlledLog = computed(() => `${open.value ? "Panel open" : "Panel closed"}, surface ${picked.value ?? "none"}, asked ${asked.value}`);
const hello: AgentSessionItem[] = [{ type: "user", id: "u1", text: "Hello" }];

const detailCalls = ((globalThis as { detailCalls?: string[] }).detailCalls ??= []);
function custom(entry: { id: string }) {
  detailCalls.push(entry.id);
  return entry.id === "e1";
}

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
</script>

<template>
  <div data-slot="example-agent-session-states">
    <div data-slot="example-live">
      <button type="button" data-slot="example-advance" @click="advance">Advance</button>
      <p data-slot="example-live-log">{{ `Turn ${turn}` }}</p>
      <div :style="frame">
        <AgentSession title="Live session" default-details-closed>
          <AgentSessionTimeline :items="live" />
        </AgentSession>
      </div>
    </div>
    <div data-slot="example-panel">
      <button type="button" data-slot="example-remount" @click="mounted += 1">Remount</button>
      <p data-slot="example-panel-log">{{ `Panel changes ${changes}` }}</p>
      <div :style="frame">
        <AgentSession :key="mounted" title="Panel session" :surfaces="surfaces" storage-key="agent-session-states-panel" @update:panel-open="changes += 1">
          <AgentSessionTimeline :items="hello" />
          <template #surface="{ surface }">
            <p data-slot="example-surface">{{ surface.label }}</p>
          </template>
        </AgentSession>
      </div>
    </div>
    <div data-slot="example-storage">
      <button type="button" data-slot="example-switch" @click="storage = storage.endsWith('a') ? 'agent-session-states-b' : 'agent-session-states-c'">Switch</button>
      <p data-slot="example-storage-log">{{ `Key ${storage.slice(-1)}` }}</p>
      <div :style="frame">
        <AgentSession :key="storage" title="Storage session" :storage-key="storage" default-details-closed>
          <AgentSessionTimeline :items="hello" />
          <template #details>
            <AgentSessionDetailsSection title="Storage details">
              <AgentSessionDetailsRow label="Key"><template #value><em data-slot="example-storage-value">{{ storage }}</em></template></AgentSessionDetailsRow>
            </AgentSessionDetailsSection>
          </template>
        </AgentSession>
      </div>
    </div>
    <div data-slot="example-controlled">
      <button type="button" data-slot="example-refuse" @click="refusing = !refusing">{{ refusing ? "Accept changes" : "Refuse changes" }}</button>
      <button type="button" data-slot="example-pick" @click="open = true; picked = 'changes'">Pick changes</button>
      <p data-slot="example-controlled-log">{{ controlledLog }}</p>
      <div :style="frame">
        <AgentSession title="Controlled session" :surfaces="surfaces" :panel-open="open" :surface="picked" @update:panel-open="panelAsked" @update:surface="surfaceAsked">
          <AgentSessionTimeline :items="hello" />
          <template #surface="{ surface }">
            <p data-slot="example-surface">{{ surface.label }}</p>
          </template>
        </AgentSession>
      </div>
    </div>
    <div data-slot="example-slots" :style="frame">
      <AgentSession title="Slots session" provider="codex" :surfaces="surfaces" default-panel-open default-surface="files">
        <template #heading>
          <h2 data-slot="example-heading">Custom heading</h2>
        </template>
        <template #actions>
          <button type="button" data-slot="example-action">Share</button>
        </template>
        <template #details>
          <AgentSessionDetailsSection title="Custom section">
            <AgentSessionDetailsRow label="Status" tone="success"><template #value><em data-slot="example-value">All good</em></template></AgentSessionDetailsRow>
          </AgentSessionDetailsSection>
        </template>
        <template #surface-files>
          <p data-slot="example-files">Files own slot</p>
        </template>
        <template #surface="{ surface }">
          <p data-slot="example-surface">{{ surface.label }} fallback</p>
        </template>
        <AgentSessionTimeline :items="slotted">
          <template #item-user="{ item }"><p data-slot="example-user">{{ `Asked: ${item.text}` }}</p></template>
          <template #item-assistant="{ item }"><p data-slot="example-assistant">{{ `Said: ${item.text}` }}</p></template>
          <template #item-divider="{ item }"><p data-slot="example-divider">{{ `Break: ${item.label}` }}</p></template>
          <template #item-work="{ item }"><p data-slot="example-work">{{ `Worked: ${item.entries.length}` }}</p></template>
        </AgentSessionTimeline>
      </AgentSession>
    </div>
    <div data-slot="example-detail" :style="frame">
      <AgentSession title="Detail session" default-details-closed>
        <AgentSessionTimeline :items="detailed">
          <template #work-detail="{ entry }"><p v-if="custom(entry)" data-slot="example-entry-detail">{{ `Custom ${entry.detail}` }}</p></template>
        </AgentSessionTimeline>
      </AgentSession>
    </div>
    <div data-slot="example-body" :style="frame">
      <AgentSession title="Body session" default-details-closed>
        <template #body><p data-slot="example-body-text">Own body</p></template>
      </AgentSession>
    </div>
  </div>
</template>
