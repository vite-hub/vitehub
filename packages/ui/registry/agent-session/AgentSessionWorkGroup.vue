<script setup lang="ts">
import { Brain, ChevronDown, CircleX, FileText, FilePenLine, Globe, ListChecks, Plug, Search, Sparkles, Terminal, Wrench } from "@lucide/vue";
import { Comment, Fragment, computed, isVNode, ref, type Component, type PropType, type VNode, type VNodeArrayChildren } from "vue";
import type { AgentSessionWorkEntry, AgentSessionWorkGroupProps, AgentSessionWorkGroupSlots, AgentSessionWorkKind } from "./types.ts";

defineOptions({ name: "AgentSessionWorkGroup" });
const { label, entries, defaultOpen } = defineProps({
  label: String,
  entries: { type: Array as PropType<AgentSessionWorkGroupProps["entries"]>, required: true },
  defaultOpen: { type: Boolean, default: false },
});
const slots = defineSlots<AgentSessionWorkGroupSlots>();

const icons: Record<AgentSessionWorkKind, Component> = {
  command: Terminal,
  edit: FilePenLine,
  read: FileText,
  search: Search,
  web: Globe,
  mcp: Plug,
  skill: Sparkles,
  thinking: Brain,
  plan: ListChecks,
  tool: Wrench,
};

const open = ref(defaultOpen);
const openRows = ref(new Set<string>());
function toggleRow(id: string) {
  const next = new Set(openRows.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  openRows.value = next;
}

const steps = (count: number) => `${count} ${count === 1 ? "step" : "steps"}`;
const failed = computed(() => entries.filter((entry) => entry.status === "error").length);

function hasContent(nodes: VNodeArrayChildren): boolean {
  return nodes.some((node) => {
    if (!isVNode(node)) return true;
    if (node.type === Comment) return false;
    return node.type !== Fragment || (Array.isArray(node.children) && hasContent(node.children));
  });
}

function customDetail(entry: AgentSessionWorkEntry): boolean {
  const nodes = slots.detail?.({ entry });
  return Array.isArray(nodes) && hasContent(nodes as VNode[]);
}
</script>

<template>
  <div data-slot="agent-session-work" :data-open="open ? '' : undefined">
    <button type="button" data-slot="agent-session-work-summary" :aria-expanded="open ? 'true' : 'false'" @click="open = !open">
      <span>{{ label ?? steps(entries.length) }}</span>
      <span v-if="label" data-slot="agent-session-work-count">{{ steps(entries.length) }}</span>
      <span v-if="failed" data-slot="agent-session-work-failed">{{ failed }} failed</span>
      <ChevronDown data-slot="agent-session-work-chevron" aria-hidden="true" />
    </button>
    <div v-if="open" data-slot="agent-session-work-list">
      <div
        v-for="entry in entries"
        :key="entry.id"
        data-slot="agent-session-work-row"
        :data-kind="entry.kind"
        :data-open="openRows.has(entry.id) ? '' : undefined"
      >
        <component
          :is="entry.detail ? 'button' : 'div'"
          data-slot="agent-session-work-line"
          :type="entry.detail ? 'button' : undefined"
          :aria-expanded="entry.detail ? (openRows.has(entry.id) ? 'true' : 'false') : undefined"
          @click="entry.detail && toggleRow(entry.id)"
        >
          <span data-slot="agent-session-work-icon" :data-status="entry.status">
            <component :is="entry.status === 'error' ? CircleX : icons[entry.kind]" aria-hidden="true" />
          </span>
          <span data-slot="agent-session-work-label">
            <span data-slot="agent-session-work-title">{{ entry.label }}</span>
            <span v-if="entry.preview" data-slot="agent-session-work-preview">{{ entry.preview }}</span>
          </span>
          <span v-if="entry.trailing" data-slot="agent-session-work-trailing">{{ entry.trailing }}</span>
        </component>
        <template v-if="entry.detail && openRows.has(entry.id)">
          <div v-if="customDetail(entry)" data-slot="agent-session-work-detail"><slot name="detail" :entry="entry" /></div>
          <pre v-else data-slot="agent-session-work-detail">{{ entry.detail }}</pre>
        </template>
      </div>
    </div>
  </div>
</template>
