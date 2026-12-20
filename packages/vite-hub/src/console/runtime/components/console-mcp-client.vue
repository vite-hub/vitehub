<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";

import { McpClient, consoleMcpAdapter, type McpCatalogEntry } from "../client/mcp-adapter";
import { consoleMcpAccount, consoleMcpEndpoint, requestConsoleMcp } from "../client/mcp-client";
import ConsoleSearch, { type ConsoleCatalogGroup } from "./console-search.vue";
import { consoleProject } from "../client/project";
import { consoleDocsBase } from "../sections";
import { useConsoleToast } from "../client/toast";
import { consoleErrorMessage } from "../client/documents";
import ConsoleConfirm from "./console-confirm.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import Icon from "./console-icon.vue";
import ConsoleMcpConnect from "./console-mcp-connect.vue";
import ConsoleMcpConnectionView from "./console-mcp-connection.vue";
import ConsoleMcpContent from "./console-mcp-content.vue";
import ConsoleSchemaForm from "./console-schema-form.vue";
import ConsoleState from "./console-state.vue";
import "./console-mcp.css";

import type { ConsoleMcpConnection, ConsoleMcpOverview } from "../mcp-client";

const props = defineProps<{ sectionsBase?: string }>();
const apiBase = props.sectionsBase?.replace(/\/sections$/, "");
const project = Boolean(props.sectionsBase);
const catalog = shallowRef<ConsoleCatalogGroup[]>([]);

const overview = ref<ConsoleMcpOverview>();
const loading = ref(true);
const error = ref<unknown>();
const toast = useConsoleToast();
const confirmOpen = ref(false);
const disconnecting = ref(false);
const connectOpen = ref(false);
const connectPreset = ref<{ another?: boolean, server: string }>();
let request: AbortController | undefined;

const client = computed(() => overview.value && consoleMcpAdapter(overview.value, update, load));
const connections = computed(() => overview.value?.connections ?? []);

const query = ref(new URLSearchParams(window.location.search));

function queryValue(name: string): string | undefined {
  return query.value.get(name) || undefined;
}

function setQuery(next: Record<string, string | undefined>): void {
  const params = new URLSearchParams(query.value);
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) params.delete(key);
    else params.set(key, value);
  }
  query.value = params;
  const search = params.size ? `?${params}` : "";
  window.history.replaceState(null, "", `${window.location.pathname}${search}`);
}

const selected = computed(() => connections.value.find(connection => connection.id === queryValue("connection")) ?? connections.value[0]);

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = undefined;
  try {
    const next = await requestConsoleMcp("mcp-client.list", project ? { origin: consoleProject().app?.origin ?? "" } : {}, controller.signal);
    if (!controller.signal.aborted) {
      overview.value = next;
      if (!selected.value) catalog.value = [];
    }
  }
  catch (cause) {
    if (!controller.signal.aborted) error.value = cause;
  }
  finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

function connect(preset?: { another?: boolean, server: string }): void {
  connectPreset.value = preset;
  connectOpen.value = true;
}

function update(connection: ConsoleMcpConnection): void {
  if (!overview.value) return;
  const index = overview.value.connections.findIndex(candidate => candidate.id === connection.id);
  const next = [...overview.value.connections];
  if (index === -1) next.push(connection);
  else next[index] = connection;
  overview.value = { ...overview.value, connections: next };
}

function connected(connection: ConsoleMcpConnection): void {
  update(connection);
  setQuery({ connection: connection.id, item: undefined, tab: undefined });
}

const account = computed(() => selected.value && consoleMcpAccount(selected.value).primary);

async function disconnect(): Promise<void> {
  const connection = selected.value;
  if (!connection) return;
  const name = account.value;
  disconnecting.value = true;
  try {
    const { revoked } = await requestConsoleMcp("mcp-client.disconnect", { id: connection.id });
    toast.show({ title: connection.auth !== "oauth" || revoked ? `${name} disconnected` : `${name} disconnected. The server did not confirm that it revoked the token.` });
    disconnected(connection.id);
  }
  catch (cause) {
    toast.error(consoleErrorMessage(cause, "Couldn't disconnect. Try again."));
    void load();
  }
  finally {
    disconnecting.value = false;
    confirmOpen.value = false;
  }
}

function disconnected(id: string): void {
  if (overview.value) overview.value = { ...overview.value, connections: overview.value.connections.filter(connection => connection.id !== id) };
  catalog.value = [];
  setQuery({ connection: undefined, item: undefined, tab: undefined });
  void load();
}

function indexCatalog(entries: McpCatalogEntry[]): void {
  const groups = [
    { kind: "tools", label: "Tools", icon: "i-lucide-wrench" },
    { kind: "prompts", label: "Prompts", icon: "i-lucide-message-square" },
    { kind: "skills", label: "Skills", icon: "i-lucide-book-open" },
    { kind: "resources", label: "Resources", icon: "i-lucide-files" },
  ];
  catalog.value = groups.map(({ kind, label, icon }) => ({
    id: `mcp-${kind}`,
    label,
    items: entries.filter(entry => entry.kind === kind).map(entry => ({
      id: `${kind}:${entry.key}`,
      icon,
      label: entry.label,
      keywords: ["mcp", kind, entry.key],
      onSelect: entry.select,
    })),
  })).filter(group => group.items.length);
}

onMounted(load);
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <ConsoleSearch v-if="sectionsBase" :extra-groups="catalog" :agents-base="`${apiBase}/agents`" :definitions-base="`${apiBase}/definitions`" :kv-base="`${apiBase}/kv`" :search-base="`${apiBase}/search`" :sections-base="sectionsBase" />
  <ConsoleSearch v-else :catalog-only="catalog" />
  <section id="mcp-client" class="flex min-h-0 flex-1 flex-col" aria-label="MCP client">
    <McpClient
      v-if="client && selected"
      :client="client"
      :connection="selected.id"
      :view="queryValue('tab')"
      :selected="queryValue('item')"
      @update:connection="setQuery({ connection: $event, item: undefined })"
      @update:view="setQuery({ tab: $event })"
      @update:selected="setQuery({ item: $event })"
      @catalog="indexCatalog"
      @connect="connect"
    >
      <template #railActions>
        <ConsoleTooltip :text="`Disconnect ${account} from this server`">
          <Button aria-label="Disconnect" data-variant="ghost" data-size="sm" data-square :disabled="disconnecting" @click="confirmOpen = true">
            <Icon name="i-lucide-unplug" data-slot="leadingIcon" />
          </Button>
        </ConsoleTooltip>
      </template>
      <template #server>
        <ConsoleMcpConnectionView
          :key="selected.id"
          :connection="selected"
          @changed="load"
          @connection="update"
        />
      </template>
      <template #arguments="{ schema, values, update, submit }">
        <ConsoleSchemaForm :model-value="values" :schema="schema" optional-arguments @update:model-value="update" @submit="submit" />
      </template>
      <template #result="{ code, outcome }">
        <ConsoleMcpContent :code :outcome />
      </template>
      <template #error="{ title, error, retry }">
        <ConsoleState compact :error="error" :title="title" :retry="retry" />
      </template>
    </McpClient>
    <McpClient v-else-if="loading && !overview" loading />
    <div v-else class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ConsoleState v-if="error" :error title="Couldn't load MCP connections" :retry="load" />
      <ConsoleState
        v-else-if="project && !overview?.servers.length"
        section="mcp"
        :docs="`${consoleDocsBase}/console/mcp-client`"
        icon="i-vitehub-mcp"
        title="This app announces no MCP server"
        description="The Console finds the MCP server of an app in the OAuth metadata that the app serves at /.well-known/oauth-protected-resource. Connect to another server from the MCP client page."
      />
      <ConsoleState
        v-else
        :section="project ? 'mcp' : 'mcp-client'"
        :docs="`${consoleDocsBase}/console/mcp-client`"
        icon="i-vitehub-mcp"
        :title="project ? 'Connect to the MCP server of this app' : 'Connect to an MCP server'"
        description="The Console connects from the server as you, with OAuth or a token, and keeps every token on the server. Your connections work in every app. Connect again as other accounts to compare what each one sees."
        :actions="[{ label: 'Connect', icon: 'i-lucide-plus', onClick: () => connect(project ? { server: overview!.servers[0]!.url } : undefined) }]"
      >
        <ul v-if="!project && overview?.servers.length" class="grid w-full max-w-md gap-2 text-start">
          <li v-for="candidate in overview.servers" :key="candidate.url" class="flex min-w-0 items-center gap-3 rounded-lg border border-default px-3 py-2.5">
            <Icon name="i-lucide-server" class="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span class="grid min-w-0 flex-1">
              <span class="truncate text-sm font-medium text-highlighted">{{ candidate.label }}</span>
              <span class="truncate font-mono text-xs text-dimmed">{{ consoleMcpEndpoint(candidate.url) }}</span>
            </span>
            <Button :aria-label="`Connect to ${candidate.label}`" data-variant="solid" data-size="xs" @click="connect({ server: candidate.url })"><span data-slot="label">Connect</span></Button>
          </li>
        </ul>
      </ConsoleState>
    </div>
  </section>

  <ConsoleConfirm v-if="selected" v-model:open="confirmOpen" :title="`Disconnect ${account}?`" confirm-label="Disconnect" destructive :loading="disconnecting" @confirm="disconnect">
    <p>
      The Console ends the MCP session<template v-if="selected.auth === 'oauth'"> and asks the authorization server to revoke the tokens</template>. To use this server as {{ account }} again, connect again.
    </p>
  </ConsoleConfirm>

  <ConsoleMcpConnect
    v-model:open="connectOpen"
    :preset="connectPreset"
    :servers="overview?.servers ?? []"
    :return-to-project="project"
    @connected="connected"
  />
</template>
