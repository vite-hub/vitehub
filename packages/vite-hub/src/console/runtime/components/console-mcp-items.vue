<script setup lang="ts">
import { consoleInitials } from "../client/format";
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";

import { consoleMcpChecks, type ConsoleMcpChecks as McpChecks } from "../client/mcp-checks";
import { consoleMcpAccount, consoleMcpPromptSchema, consoleMcpToolHints, requestConsoleMcp } from "../client/mcp-client";
import ConsoleEmpty from "./console-empty.vue";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleMcpChecks from "./console-mcp-checks.vue";
import ConsoleMcpContent from "./console-mcp-content.vue";
import ConsoleSchemaForm from "./console-schema-form.vue";
import ConsoleState from "./console-state.vue";
import ConsoleTooltip from "./console-tooltip.vue";

import type { ConsoleMcpConnection, ConsoleMcpListKind, ConsoleMcpOutcome } from "../mcp-client";
import ConsoleBadge from "./console-badge.vue";
import ConsoleAvatar from "./console-avatar.vue";
import ConsoleKbd from "./console-kbd.vue";

const props = defineProps<{
  connection: ConsoleMcpConnection;
  readOnly?: boolean;
  kind: "prompts" | "resources" | "tools";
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
const templates = ref<Item[]>([]);
const loading = ref(false);
const error = ref<unknown>();
const filter = ref("");
function clearFilter(): void {
  filter.value = "";
}
const values = ref<Record<string, unknown>>({});
const templateUri = ref("");
const runAs = ref<string[]>([props.connection.id]);
const results = ref<Record<string, Result>>({});
let request: AbortController | undefined;

const nouns = { prompts: "prompts", resources: "resources", tools: "tools" } as const;
const toolsReadOnly = computed(() => props.readOnly && props.kind === "tools");
const action = computed(() => ({ prompts: "Get prompt", resources: "Read", tools: "Run" })[props.kind]);

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function keyOf(item: Item): string {
  return text(item.uri) || text(item.uriTemplate) || text(item.name);
}

function firstLine(value: unknown): string {
  return text(value).split("\n").find(line => line.trim())?.trim() ?? "";
}

const query = computed(() => filter.value.trim().toLowerCase());
const matches = (item: Item) => !query.value || `${text(item.name)} ${text(item.title)} ${text(item.uri)} ${text(item.uriTemplate)} ${text(item.description)}`.toLowerCase().includes(query.value);
const visibleItems = computed(() => items.value.filter(matches));
const visibleTemplates = computed(() => templates.value.filter(matches));
const hasEntries = computed(() => items.value.length > 0 || templates.value.length > 0);
const current = computed(() => [...items.value, ...templates.value].find(item => keyOf(item) === selected.value));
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

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = undefined;
  try {
    const pages = async (kind: ConsoleMcpListKind) => {
      const response = await requestConsoleMcp("mcp-client.items", { id: props.connection.id, kind }, controller.signal);
      if (kind === "tools" && !controller.signal.aborted) checks.value = consoleMcpChecks({ server: response.connection.server, tools: response.items });
      emit("connection", response.connection);
      return response.items;
    };
    const list = await pages(props.kind);
    const templateList = props.kind === "resources" && !controller.signal.aborted ? await pages("resource-templates") : [];
    if (controller.signal.aborted) return;
    items.value = list;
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

function choose(item: Item): void {
  selected.value = keyOf(item);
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
  <ConsoleMcpChecks
    v-if="checks && !loading && !error"
    :report="checks"
    class="border-b border-default px-4 py-2"
  />
  <div class="grid min-h-0 flex-1" :class="hasEntries && 'lg:grid-cols-[minmax(15rem,18rem)_minmax(0,1fr)]'">
    <!-- The list. On a narrow screen it gives way to the selected item. -->
    <section
      class="flex min-h-0 flex-col border-default"
      :class="[selected ? 'hidden lg:flex' : 'flex', hasEntries && 'lg:border-e']"
      :aria-label="`${connection.label} ${nouns[kind]}`"
    >
      <div class="flex items-center gap-2 border-b border-default px-3 py-2">
        <ConsoleInput
          v-model="filter"
          class="min-w-0 flex-1"
          icon="i-lucide-search"
          :placeholder="`Filter ${nouns[kind]}…`"
          :aria-label="`Filter ${nouns[kind]}`"
        />
        <ConsoleTooltip :text="`Reload ${nouns[kind]}`">
          <Button :aria-label="`Reload ${nouns[kind]}`" data-variant="ghost" data-size="sm" data-square :disabled="loading" :aria-busy="loading || undefined" @click="load"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
        </ConsoleTooltip>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto p-2" :aria-busy="loading">
        <ConsoleState v-if="error" compact :error="error" :title="`Couldn't load the ${nouns[kind]}`" :retry="load" />
        <template v-else-if="loading && !items.length && !templates.length">
          <div v-for="index in 6" :key="index" data-slot="skeleton" aria-hidden="true" class="mb-1 h-11 w-full rounded-md" />
        </template>
        <ConsoleEmpty v-else-if="!items.length && !templates.length" variant="naked" size="xs" icon="i-lucide-inbox" :title="`No ${nouns[kind]}`" :description="`This server lists no ${nouns[kind]}.`" />
        <template v-else>
          <ConsoleEmpty
            v-if="!visibleItems.length && !visibleTemplates.length"
            variant="naked"
            size="xs"
            icon="i-lucide-search"
            :title="`No ${nouns[kind]} match “${filter}”`"
            description="Try another name."
            :actions="[{ label: 'Clear filter', variant: 'ghost', onClick: clearFilter }]"
           />
          <ul class="grid gap-px">
            <li v-for="item in visibleItems" :key="keyOf(item)">
              <button
                type="button"
                class="vitehub-mcp-item"
                :aria-current="selected === keyOf(item) ? 'true' : undefined"
                @click="choose(item)"
              >
                <span class="truncate font-mono text-xs font-medium text-highlighted">{{ kind === "resources" ? text(item.title) || text(item.name) : text(item.name) }}</span>
                <span class="truncate text-xs text-dimmed" :class="kind === 'resources' ? 'font-mono' : ''">{{ kind === "resources" ? text(item.uri) : firstLine(item.description) || text(item.title) }}</span>
              </button>
            </li>
          </ul>
          <template v-if="visibleTemplates.length">
            <p class="vitehub-console__section-heading">Templates</p>
            <ul class="grid gap-px">
              <li v-for="item in visibleTemplates" :key="keyOf(item)">
                <button type="button" class="vitehub-mcp-item" :aria-current="selected === keyOf(item) ? 'true' : undefined" @click="choose(item)">
                  <span class="truncate font-mono text-xs font-medium text-highlighted">{{ text(item.title) || text(item.name) }}</span>
                  <span class="truncate font-mono text-xs text-dimmed">{{ text(item.uriTemplate) }}</span>
                </button>
              </li>
            </ul>
          </template>
        </template>
      </div>
    </section>

    <!-- The selected item: what it is, its arguments, and the results. -->
    <section
      v-if="current"
      class="@container min-h-0 overflow-y-auto"
      :aria-label="text(current.name) || text(current.uri)"
      @keydown.meta.enter.prevent="run"
      @keydown.ctrl.enter.prevent="run"
    >
      <div class="vitehub-console-page grid gap-6">
        <header class="grid gap-2">
          <Button class="-ms-2 w-fit lg:hidden" data-variant="ghost" data-size="xs" @click="selected = undefined"><Icon name="i-lucide-arrow-left" data-slot="leadingIcon" /><span data-slot="label">{{ `All ${nouns[kind]}` }}</span></Button>
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="min-w-0 break-all font-mono text-sm font-semibold text-highlighted">{{ text(current.name) || text(current.uriTemplate) }}</h3>
            <ConsoleBadge v-for="hint in consoleMcpToolHints(current)" :key="hint.label" :color="hint.tone" size="sm" :label="hint.label" />
            <span v-if="text(current.mimeType)" class="font-mono text-xs text-dimmed">{{ text(current.mimeType) }}</span>
          </div>
          <p v-if="text(current.title) && text(current.title) !== text(current.name)" class="text-[13px] font-medium text-default">{{ text(current.title) }}</p>
          <p v-if="text(current.uri)" class="break-all font-mono text-xs text-muted">{{ text(current.uri) }}</p>
          <p v-if="text(current.description)" class="max-w-[68ch] whitespace-pre-line text-pretty text-[13px] leading-relaxed text-muted">{{ text(current.description) }}</p>
        </header>

        <p v-if="toolsReadOnly" class="text-sm text-muted">Calling tools requires full access to the MCP client.</p>
        <section v-else-if="kind !== 'resources'" class="grid gap-2" aria-labelledby="vitehub-mcp-arguments">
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
              <ConsoleMcpChecks v-if="result.checks" :report="result.checks" />
              <ConsoleMcpContent :outcome="result.outcome" />
            </template>
          </article>
        </div>
      </div>
    </section>
    <div v-else-if="hasEntries" class="hidden min-h-0 place-items-center p-6 text-center lg:grid">
      <p class="max-w-xs text-pretty text-[13px] text-muted">
        Choose {{ kind === "resources" ? "a resource" : kind === "tools" ? "a tool" : "a prompt" }} to {{ kind === "resources" ? "read it" : kind === "tools" ? "call it" : "fill it in" }}.
      </p>
    </div>
  </div>
</template>

<style>
/* One row of the item list: the name and one quiet line under it, like the detailed rows of the section sidebar. */
.vitehub-mcp-item {
  border-radius: calc(var(--radius) * 1.5);
  display: grid;
  gap: 0.125rem;
  min-height: 2.75rem;
  padding: 0.375rem 0.5rem;
  text-align: start;
  width: 100%;
}

.vitehub-mcp-item:hover {
  background: var(--muted);
}

.vitehub-mcp-item[aria-current="true"] {
  background: var(--ui-bg-accented);
}
</style>
