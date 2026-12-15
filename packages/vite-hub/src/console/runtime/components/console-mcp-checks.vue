<script setup lang="ts">
import { computed, ref } from "vue";

import { consoleNumber } from "../client/format";
import { MCP_CLIENT_LABELS, mcpDocsUrl } from "../client/mcp-checks";
import ConsoleCodeText from "./console-code-text.vue";
import Icon from "./console-icon.vue";
import ConsoleSelect from "./console-select.vue";

import type { ConsoleMcpChecks } from "../client/mcp-checks";

const props = defineProps<{ report: ConsoleMcpChecks }>();

const clients = [
  { label: "All clients", value: "all" },
  ...Object.entries(MCP_CLIENT_LABELS).map(([value, label]) => ({ label, value })),
];
const client = ref("all");
const expanded = ref(false);
const tone = { error: "text-error", warn: "text-warning", info: "text-muted" };
const severity = { error: "Error", warn: "Warning", info: "Info" };
const findings = computed(() => "findings" in props.report ? props.report.findings : []);
const visible = computed(() => findings.value.flatMap(finding => {
  const clients = "clients" in finding ? finding.clients : [finding.client];
  if (client.value !== "all" && !clients.some(id => id === client.value)) return [];
  const match = "findings" in finding ? finding.findings.find(item => item.client === client.value) : undefined;
  return [{
    clients: clients.map(id => MCP_CLIENT_LABELS[id]).join(", "),
    code: "code" in finding ? finding.code : undefined,
    fix: match?.fix ?? finding.fix,
    message: match?.message ?? ("brief" in finding ? finding.brief : finding.message),
    severity: match?.severity ?? finding.severity,
    tool: finding.tool,
  }];
}));
</script>

<template>
  <div v-if="'error' in report" class="text-xs text-muted [overflow-wrap:anywhere]">Could not check compatibility. {{ report.error }}</div>
  <details v-else class="group min-w-0 text-xs" @toggle="expanded = $event.newState === 'open'">
    <summary class="flex w-fit cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-muted select-none hover:text-highlighted">
      <Icon name="i-lucide-chevron-right" class="size-3.5 group-open:rotate-90" aria-hidden="true" />
      <span class="font-medium text-highlighted">{{ report.label }} compatibility</span>
      <span class="tabular-nums" :title="report.label === 'Result' ? 'Text or structured content only. Excludes media.' : 'Tool definitions and server instructions.'">≈{{ consoleNumber(report.tokens) }} Claude tokens</span>
      <span v-if="expanded && client !== 'all'">{{ visible.length }} of {{ report.findings.length }} findings</span>
      <span v-else-if="report.findings[0]" :class="tone[report.findings[0].severity]">{{ report.findings.length }} {{ report.findings.length === 1 ? "finding" : "findings" }}</span>
      <span v-else>No findings</span>
    </summary>
    <div v-if="expanded" class="mt-3 grid min-w-0 gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <ConsoleSelect v-model="client" aria-label="Filter by MCP client" :items="clients" class="max-w-full" />
        <span class="text-muted">Checked locally with <a href="https://ismcpok.dev" class="underline" target="_blank" rel="noreferrer">is-mcp-ok</a></span>
      </div>
      <ul v-if="visible.length" class="max-h-72 divide-y divide-default overflow-y-auto">
        <li v-for="(finding, index) in visible" :key="index" class="grid gap-1 py-2 [overflow-wrap:anywhere]">
          <div class="flex flex-wrap items-center gap-x-2">
            <span :class="tone[finding.severity]">{{ severity[finding.severity] }}</span>
            <a v-if="finding.code" :href="mcpDocsUrl(finding.code)" class="font-mono text-muted underline" target="_blank" rel="noreferrer">{{ finding.code }}</a>
            <code v-if="finding.tool" class="font-medium text-highlighted">{{ finding.tool }}</code>
            <span v-if="client === 'all'" class="text-muted">{{ finding.clients }}</span>
          </div>
          <p class="text-default"><ConsoleCodeText :text="finding.message" /></p>
          <p class="flex items-start gap-1.5 text-muted">
            <Icon name="i-lucide-arrow-right" class="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span><span class="sr-only">Suggested fix. </span><ConsoleCodeText :text="finding.fix" /></span>
          </p>
        </li>
      </ul>
      <p v-else class="text-muted">No compatibility issues found.</p>
    </div>
  </details>
</template>
