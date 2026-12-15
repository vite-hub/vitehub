<script setup lang="ts">
import { consoleInitials } from "../client/format";
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";

import { McpExplorer, consoleMcpChecks, mcpItemKey, type ConsoleMcpChecks as McpChecks } from "../client/mcp-checks";
import { consoleMcpAccount, consoleMcpPromptSchema, consoleMcpToolHints, requestConsoleMcp } from "../client/mcp-client";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleMcpChecks from "./console-mcp-checks.vue";
import ConsoleMcpContent from "./console-mcp-content.vue";
import ConsoleSchemaForm from "./console-schema-form.vue";
import ConsoleState from "./console-state.vue";
import ConsoleTabs from "./console-tabs.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import "./console-mcp.css";

import type { ConsoleMcpConnection, ConsoleMcpListKind, ConsoleMcpOutcome } from "../mcp-client";
import ConsoleBadge from "./console-badge.vue";
import ConsoleAvatar from "./console-avatar.vue";
import ConsoleKbd from "./console-kbd.vue";

const props = defineProps<{
  connection: ConsoleMcpConnection;
  readOnly?: boolean;
  kind: "prompts" | "resources" | "skills" | "tools";
  peers: readonly ConsoleMcpConnection[];
}>();

const emit = defineEmits<{
  connection: [connection: ConsoleMcpConnection];
  failed: [];
}>();

const selected = defineModel<string | undefined>("selected");

type Item = Record<string, unknown>;
interface Result { checks?: McpChecks, error?: unknown, outcome?: ConsoleMcpOutcome, pending?: boolean }

const items = shallowRef<Item[]>([]);
const checks = shallowRef<McpChecks>();
const templates = shallowRef<Item[]>([]);
const loading = ref(false);
const error = ref<unknown>();
const values = ref<Record<string, unknown>>({});
const templateUri = ref("");
const runAs = ref<string[]>([props.connection.id]);
const results = ref<Record<string, Result>>({});
let request: AbortController | undefined;

const pane = ref("inspector");
const pointerSwitch = ref(false);
const listKind = computed(() => props.kind === "skills" ? "resources" : props.kind);
const toolsReadOnly = computed(() => props.readOnly && props.kind === "tools");
const action = computed(() => ({ prompts: "Get prompt", resources: "Read", tools: "Run" })[listKind.value]);

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const current = computed(() => [...items.value, ...templates.value].find(item => mcpItemKey(item) === selected.value));
const isTemplate = computed(() => Boolean(current.value && text(current.value.uriTemplate)));
const schema = computed<Record<string, unknown> | undefined>(() => {
  if (!current.value) return undefined;
  if (props.kind === "prompts") return consoleMcpPromptSchema(current.value);
  return props.kind === "tools" && current.value.inputSchema instanceof Object ? current.value.inputSchema as Record<string, unknown> : undefined;
});
const hasArguments = computed(() => Object.keys((schema.value?.properties as Record<string, unknown> | undefined) ?? {}).length > 0);
const running = computed(() => Object.values(results.value).some(result => result.pending));
const shownResults = computed(() => runAs.value.flatMap(id => {
  const connection = props.peers.find(peer => peer.id === id);
  const result = results.value[id];
  return connection && result ? [{ connection, result }] : [];
}));

const answers = computed(() => shownResults.value.flatMap(({ connection, result }) => result.checks ? [{ connection, report: result.checks }] : []));
const panes = computed(() => {
  const count = (report: McpChecks) => "error" in report ? 0 : "budget" in report ? report.diagnostics.length : report.clientFindings.length;
  const findings = answers.value.reduce((sum, { report }) => sum + count(report), checks.value ? count(checks.value) : 0);
  return [
    { label: "Inspector", value: "inspector" },
    { label: "Doctor", value: "doctor", badge: findings || undefined },
  ];
});

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = undefined;
  try {
    const pages = async (kind: ConsoleMcpListKind) => {
      const response = await requestConsoleMcp("mcp-client.items", { id: props.connection.id, kind }, controller.signal);
      if (controller.signal.aborted) return [];
      if (kind === "tools") checks.value = consoleMcpChecks({ server: response.connection.server, tools: response.items });
      emit("connection", response.connection);
      return response.items;
    };
    const list = await pages(listKind.value);
    const templateList = props.kind === "resources" && !controller.signal.aborted ? await pages("resource-templates") : [];
    if (controller.signal.aborted) return;
    items.value = props.kind === "skills" ? list.filter(item => text(item.uri).startsWith("skill://")) : list;
    templates.value = templateList;
    if (selected.value && !current.value) selected.value = undefined;
  }
  catch (cause) {
    if (controller.signal.aborted) return;
    error.value = cause;
    emit("failed");
  }
  finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

function toggleRunAs(id: string): void {
  if (runAs.value.includes(id)) {
    if (runAs.value.length > 1) runAs.value = runAs.value.filter(candidate => candidate !== id);
  }
  else runAs.value = props.peers.filter(peer => peer.id === id || runAs.value.includes(peer.id)).map(peer => peer.id);
}

function input(id: string): { input: Record<string, unknown>, operation: "mcp-client.call" | "mcp-client.prompt" | "mcp-client.read" } {
  const item = current.value!;
  if (props.kind === "tools") return { input: { arguments: values.value, id, tool: text(item.name) }, operation: "mcp-client.call" };
  if (props.kind === "prompts") {
    const strings = Object.fromEntries(Object.entries(values.value).flatMap(([name, value]) => value === undefined || value === "" ? [] : [[name, String(value)]]));
    return { input: { arguments: strings, id, name: text(item.name) }, operation: "mcp-client.prompt" };
  }
  return { input: { id, uri: isTemplate.value ? templateUri.value : text(item.uri) }, operation: "mcp-client.read" };
}

async function run(): Promise<void> {
  if (toolsReadOnly.value || !current.value || running.value) return;
  const ids = [...runAs.value];
  results.value = Object.fromEntries(ids.map(id => [id, { pending: true }]));
  const batch = results.value;
  const name = text(current.value.name);
  await Promise.all(ids.map(async (id) => {
    const call = input(id);
    try {
      const outcome = await requestConsoleMcp(call.operation, call.input);
      const checks = call.operation === "mcp-client.call" && outcome.result
        ? consoleMcpChecks({ name, result: outcome.result, tools: id === props.connection.id ? items.value : undefined })
        : undefined;
      batch[id] = { checks, outcome };
      emit("connection", outcome.connection);
    }
    catch (cause) {
      batch[id] = { error: cause };
      emit("failed");
    }
  }));
}

watch(() => props.kind, () => {
  items.value = [];
  checks.value = undefined;
  templates.value = [];
  void load();
}, { immediate: true });
watch(() => props.connection.id, (id) => {
  runAs.value = [id];
  void load();
});
watch(selected, () => {
  values.value = {};
  results.value = {};
  templateUri.value = current.value ? text(current.value.uriTemplate) : "";
});
watch(current, (item) => {
  if (item && !templateUri.value) templateUri.value = text(item.uriTemplate);
});
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <Teleport v-if="kind === 'tools' && checks" defer to="#vitehub-account-actions">
    <div :data-motion="pointerSwitch ? undefined : 'none'" @pointerdown.capture="pointerSwitch = true" @keydown.capture="pointerSwitch = false">
      <ConsoleTabs
        v-model="pane"
        size="xs"
        :items="panes"
        aria-label="Tool views"
        list-class="relative flex h-(--ui-header-height) items-center gap-1 border-b border-transparent [&>button]:min-h-11 [&>button]:transition-none"
      />
    </div>
  </Teleport>
  <section v-if="pane === 'doctor' && checks" class="min-h-0 flex-1 overflow-y-auto" aria-label="Doctor">
    <div class="vitehub-console-page grid grid-cols-1 gap-6">
      <article v-for="answer in answers" :key="answer.connection.id" class="grid min-w-0 gap-2">
        <h3 class="text-sm font-medium wrap-anywhere text-highlighted">{{ consoleMcpAccount(answer.connection).primary }} · {{ selected }}</h3>
        <ConsoleMcpChecks :report="answer.report" />
      </article>
      <ConsoleMcpChecks :report="checks" />
    </div>
  </section>
  <McpExplorer
    v-show="pane === 'inspector'"
    v-model:selected="selected"
    :items="items"
    :templates="templates"
    :kind="kind"
    :label="`${connection.label} ${kind}`"
    :loading="loading"
  >
    <template #reload>
      <ConsoleTooltip :text="`Reload ${kind}`">
        <Button :aria-label="`Reload ${kind}`" data-variant="ghost" data-size="sm" data-square :aria-disabled="loading || undefined" :aria-busy="loading || undefined" @click="!loading && load()"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
      </ConsoleTooltip>
    </template>
    <template v-if="error || (loading && !items.length && !templates.length)" #status>
      <ConsoleState v-if="error" compact :error="error" :title="`Couldn't load the ${kind}`" :retry="load" />
      <template v-else>
        <div v-for="index in 6" :key="index" data-slot="skeleton" aria-hidden="true" class="mb-1 h-11 w-full rounded-md" />
      </template>
    </template>
    <template #badges="{ item }">
      <ConsoleBadge v-for="hint in consoleMcpToolHints(item)" :key="hint.label" :color="hint.tone" size="sm" :label="hint.label" />
    </template>
    <template #default>
      <div class="grid min-w-0 gap-6" @keydown.meta.enter.prevent="run" @keydown.ctrl.enter.prevent="run">
        <p v-if="toolsReadOnly" class="text-sm text-muted">Calling tools requires full access to the MCP client.</p>
        <section v-else-if="listKind !== 'resources'" class="grid gap-2" aria-labelledby="vitehub-mcp-arguments">
          <h4 id="vitehub-mcp-arguments" class="text-xs font-medium text-muted">Arguments</h4>
          <ConsoleSchemaForm v-if="schema && hasArguments" v-model="values" :schema="schema" unfolded @submit="run" />
          <p v-else class="text-[13px] text-dimmed">This {{ kind === "tools" ? "tool" : "prompt" }} takes no arguments.</p>
        </section>
        <ConsoleField v-else-if="isTemplate" label="URI" description="Fill in the variables of the template." class="grid gap-1">
          <ConsoleInput v-model="templateUri" class="w-full font-mono" spellcheck="false" autocomplete="off" />
        </ConsoleField>

        <div v-if="!toolsReadOnly" class="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button data-variant="solid" data-size="sm" :disabled="(isTemplate && !templateUri.trim()) || running" :aria-busy="running || undefined" @click="run"><Icon v-if="running" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-play" data-slot="leadingIcon" /><span data-slot="label">{{ action }}</span></Button>
          <span class="hidden text-xs text-dimmed sm:inline"><ConsoleKbd value="meta" size="sm" /> <ConsoleKbd value="enter" size="sm" /></span>
          <div v-if="peers.length > 1" class="flex min-w-0 flex-wrap items-center gap-1.5 sm:ms-auto" role="group" aria-label="Run as">
            <span class="text-xs text-dimmed">Run as</span>
            <Button
              v-for="peer in peers"
              :key="peer.id"
              :class="runAs.includes(peer.id) ? 'bg-elevated text-highlighted' : 'text-muted'"
              :aria-pressed="runAs.includes(peer.id)"
              data-variant="ghost"
              data-size="xs"
              @click="toggleRunAs(peer.id)"
            >
              <ConsoleAvatar :src="peer.identity?.picture" :alt="consoleMcpAccount(peer).primary" :text="consoleInitials(consoleMcpAccount(peer).primary)" size="3xs" />
              <span class="max-w-32 truncate">{{ consoleMcpAccount(peer).primary }}</span>
            </Button>
          </div>
        </div>

        <div v-if="shownResults.length" class="grid gap-3" :class="shownResults.length > 1 ? '@3xl:grid-cols-2' : ''" aria-live="polite">
          <article v-for="{ connection: peer, result } in shownResults" :key="peer.id" class="grid min-w-0 content-start gap-3 rounded-lg border border-default p-3">
            <header v-if="shownResults.length > 1" class="flex min-w-0 items-center gap-2">
              <ConsoleAvatar :src="peer.identity?.picture" :alt="consoleMcpAccount(peer).primary" :text="consoleInitials(consoleMcpAccount(peer).primary)" size="2xs" />
              <span class="truncate text-[13px] font-medium text-highlighted">{{ consoleMcpAccount(peer).primary }}</span>
              <span v-if="consoleMcpAccount(peer).secondary" class="truncate text-xs text-dimmed">{{ consoleMcpAccount(peer).secondary }}</span>
            </header>
            <div v-if="result.pending" class="grid gap-2" role="status" aria-label="Waiting for the server">
              <div data-slot="skeleton" aria-hidden="true" class="h-5 w-24" />
              <div data-slot="skeleton" aria-hidden="true" class="h-20 w-full" />
            </div>
            <ConsoleState v-else-if="result.error" compact :error="result.error" title="The request failed" />
            <template v-else-if="result.outcome">
              <ConsoleMcpContent :outcome="result.outcome" />
            </template>
          </article>
        </div>
      </div>
    </template>
  </McpExplorer>
</template>
