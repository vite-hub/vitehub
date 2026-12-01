<script setup lang="ts">
import "../core/vitehub.css";
import "./tool-list.css";
import { ChevronDown } from "@lucide/vue";
import { getCurrentInstance, useSlots } from "vue";
import ToolListSchema from "./ToolListSchema.vue";
import type { ToolListEmits, ToolListProps, ToolListSlots, ToolListTool } from "./types.ts";

defineOptions({ name: "ToolList" });
const { tools, calls } = defineProps<ToolListProps>();
const emit = defineEmits<ToolListEmits>();
defineSlots<ToolListSlots>();
const slots = useSlots();
const instance = getCurrentInstance();
const selectable = () => Boolean(instance?.vnode.props?.onSelect);

function countOf(tool: ToolListTool): string | undefined {
  const count = calls?.[tool.name];
  return count ? `${count} call${count === 1 ? "" : "s"}` : undefined;
}

function used(tool: ToolListTool): "true" | "false" | undefined {
  if (!calls) return undefined;
  return calls[tool.name] ? "true" : "false";
}

function detailed(tool: ToolListTool): boolean {
  return Boolean(tool.description || tool.inputSchema !== undefined || tool.outputSchema !== undefined);
}

function select(event: MouseEvent, tool: ToolListTool) {
  event.preventDefault();
  event.stopPropagation();
  emit("select", { tool });
}
</script>

<template>
  <div data-slot="tool-list">
    <template v-for="tool in tools" :key="tool.name">
      <component :is="detailed(tool) ? 'details' : 'div'" :data-slot="detailed(tool) ? 'tool-list-disclosure' : 'tool-list-item'" :data-used="used(tool)">
        <component :is="detailed(tool) ? 'summary' : 'div'" data-slot="tool-list-row">
          <span v-if="slots.icon && tool.icon" aria-hidden="true" data-slot="tool-list-icon"><slot name="icon" :tool="tool" :icon="tool.icon" /></span>
          <code>{{ tool.name }}</code>
          <small v-if="detailed(tool) || tool.label">{{ tool.label || tool.description || "Tool contract" }}</small>
          <template v-if="calls">
            <button
              v-if="countOf(tool) && selectable()"
              type="button"
              data-slot="tool-list-count"
              :aria-label="`${countOf(tool)}, show the first call`"
              title="Show the first call"
              @click="select($event, tool)"
            >
              {{ countOf(tool) }}
            </button>
            <span v-else data-slot="tool-list-count" :aria-label="countOf(tool) ?? 'Not used'">{{ countOf(tool) ?? "—" }}</span>
          </template>
          <span v-if="detailed(tool)" aria-hidden="true" data-slot="tool-list-chevron"><slot name="chevron"><ChevronDown /></slot></span>
        </component>
        <div v-if="detailed(tool)" data-slot="tool-list-body">
          <p v-if="tool.mcp">MCP tool: <code>{{ tool.mcp.name }}</code> on <code>{{ tool.mcp.server }}</code></p>
          <p v-if="tool.description">{{ tool.description }}</p>
          <ToolListSchema label="Input schema" :schema="tool.inputSchema" />
          <ToolListSchema label="Output schema" :schema="tool.outputSchema" />
        </div>
      </component>
    </template>
  </div>
</template>
