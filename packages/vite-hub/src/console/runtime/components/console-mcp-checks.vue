<script setup lang="ts">
import { computed } from "vue";

import { consoleNumber } from "../client/format";
import { MCP_CLIENT_LABELS, McpAnswers, McpConsole, mcpBudgetCost } from "../client/mcp-checks";

import type { ConsoleMcpChecks } from "../client/mcp-checks";

const props = defineProps<{ report: ConsoleMcpChecks }>();
const summary = computed(() => {
  const report = props.report;
  if ("error" in report) return;
  if ("budget" in report) return { count: report.diagnostics.length, label: "Tool list", tokens: mcpBudgetCost(report.budget) };
  return { count: report.clientFindings.length, label: "Result", tokens: report.tokens, missingTool: report.missingTool };
});
</script>

<template>
  <div v-if="'error' in report" class="text-xs text-muted wrap-anywhere">Could not check compatibility. {{ report.error }}</div>
  <section v-else-if="summary" class="grid min-w-0 gap-3 text-xs" :aria-label="`${summary.label} compatibility`">
    <header class="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
      <h3 class="text-sm font-medium text-highlighted">{{ summary.label }} compatibility</h3>
      <span class="tabular-nums" :title="summary.label === 'Result' ? 'Text or structured content only. Excludes media.' : 'Tool definitions and server instructions.'">≈{{ consoleNumber(summary.tokens) }} Claude tokens</span>
      <span v-if="summary.count">{{ summary.count }} {{ summary.count === 1 ? "finding" : "findings" }}</span>
      <span v-else-if="!summary.missingTool">No findings</span>
      <span v-if="summary.missingTool">Claude Code size check incomplete: no tool definition for this account.</span>
    </header>
    <div class="ismcpok min-w-0">
      <div class="mc-res">
        <McpConsole v-if="'budget' in report" :report />
        <McpAnswers v-else :answers="[report]" :labels="MCP_CLIENT_LABELS" open />
      </div>
    </div>
  </section>
</template>
