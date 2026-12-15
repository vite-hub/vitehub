<script setup lang="ts">
import { computed, ref } from "vue";

import { consoleNumber } from "../client/format";
import { MCP_CLIENT_LABELS, McpAnswers, McpConsole, mcpBudgetCost } from "../client/mcp-checks";
import Icon from "./console-icon.vue";

import type { ConsoleMcpChecks } from "../client/mcp-checks";

const props = defineProps<{ report: ConsoleMcpChecks }>();
const expanded = ref(false);
const summary = computed(() => {
  const report = props.report;
  if ("error" in report) return;
  if ("budget" in report) return { count: report.diagnostics.length, label: "Tool list", tokens: mcpBudgetCost(report.budget) };
  return { count: report.clientFindings.length, label: "Result", tokens: report.tokens, missingTool: report.missingTool };
});
</script>

<template>
  <div v-if="'error' in report" class="text-xs text-muted wrap-anywhere">Could not check compatibility. {{ report.error }}</div>
  <details v-else-if="summary" class="group min-w-0 shrink-0 text-xs" @toggle="expanded = $event.newState === 'open'">
    <summary class="flex w-fit cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-muted select-none hover:text-highlighted">
      <Icon name="i-lucide-chevron-right" class="size-3.5 group-open:rotate-90" aria-hidden="true" />
      <span class="font-medium text-highlighted">{{ summary.label }} compatibility</span>
      <span class="tabular-nums" :title="summary.label === 'Result' ? 'Text or structured content only. Excludes media.' : 'Tool definitions and server instructions.'">≈{{ consoleNumber(summary.tokens) }} Claude tokens</span>
      <span v-if="summary.count">{{ summary.count }} {{ summary.count === 1 ? "finding" : "findings" }}</span>
      <span v-else-if="!summary.missingTool">No findings</span>
      <span v-if="summary.missingTool">Claude Code size check incomplete: no tool definition for this account.</span>
    </summary>
    <div v-if="expanded" class="ismcpok mt-2 max-h-96 overflow-auto">
      <div class="mc-res">
        <McpConsole v-if="'budget' in report" :report="report" />
        <McpAnswers v-else :answers="[report]" :labels="MCP_CLIENT_LABELS" open />
      </div>
    </div>
  </details>
</template>
