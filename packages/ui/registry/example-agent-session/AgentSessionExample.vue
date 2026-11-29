<script setup lang="ts">
import { FileText, GitCompare } from "@lucide/vue";
import { AgentSession, AgentSessionDetailsRow, AgentSessionDetailsSection, AgentSessionTimeline, type AgentSessionItem, type AgentSessionSurface } from "../agent-session/index.ts";

const surfaces: AgentSessionSurface[] = [
  { id: "files", label: "Files", icon: FileText, shortcut: "f" },
  { id: "changes", label: "Changes", icon: GitCompare, shortcut: "c" },
];
const items: AgentSessionItem[] = [
  { type: "user", id: "u1", text: "Add a footer to the home page." },
  {
    type: "work",
    id: "w1",
    entries: [
      { id: "e1", kind: "read", label: "Read", preview: "app/pages/index.vue" },
      { id: "e2", kind: "edit", label: "Edited", preview: "app/pages/index.vue", trailing: "+8 −0" },
    ],
  },
  { type: "assistant", id: "a1", text: "I added a footer with the copyright line." },
];
</script>

<template>
  <div data-slot="example-agent-session" style="height: 28rem">
    <AgentSession title="Add a footer" provider="codex" :surfaces="surfaces" default-details-closed>
      <AgentSessionTimeline :items="items" />
      <template #details>
        <AgentSessionDetailsSection title="Session">
          <AgentSessionDetailsRow label="Status" value="Done" tone="success" />
          <AgentSessionDetailsRow label="Branch" value="feat/footer" />
        </AgentSessionDetailsSection>
      </template>
      <template #surface="{ surface }">
        <p data-slot="example-agent-session-surface">{{ surface.label }}</p>
      </template>
    </AgentSession>
  </div>
</template>
