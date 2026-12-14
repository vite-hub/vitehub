<script setup lang="ts">
import { consoleInitials } from "../client/format";
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { consoleMcpAccount, consoleMcpEndpoint, consoleMcpStatus, groupConsoleMcpConnections, requestConsoleMcp } from "../client/mcp-client";
import { consoleDocsBase } from "../sections";
import ConsoleMcpConnect from "./console-mcp-connect.vue";
import ConsoleMcpConnectionView from "./console-mcp-connection.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";

import type { ConsoleMcpConnection, ConsoleMcpOverview } from "../mcp-client";
import ConsoleAvatar from "./console-avatar.vue";

const overview = ref<ConsoleMcpOverview>();
const loading = ref(true);
const error = ref<unknown>();
const connectOpen = ref(false);
const connectPreset = ref<{ another?: boolean, server: string }>();
let request: AbortController | undefined;

const groups = computed(() => overview.value ? groupConsoleMcpConnections(overview.value) : []);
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
const peers = computed(() => selected.value ? connections.value.filter(connection => connection.url === selected.value!.url) : []);
const tab = computed({ get: () => queryValue("tab") ?? "tools", set: (value: string) => setQuery({ item: undefined, tab: value }) });
const item = computed({ get: () => queryValue("item"), set: (value: string | undefined) => setQuery({ item: value }) });

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = undefined;
  try {
    const next = await requestConsoleMcp("mcp-client.list", {}, controller.signal);
    if (!controller.signal.aborted) overview.value = next;
  }
  catch (cause) {
    if (!controller.signal.aborted) error.value = cause;
  }
  finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

function open(connection: ConsoleMcpConnection): void {
  if (connection.id !== selected.value?.id) setQuery({ connection: connection.id, item: undefined });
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

function disconnected(id: string): void {
  if (overview.value) overview.value = { ...overview.value, connections: overview.value.connections.filter(connection => connection.id !== id) };
  setQuery({ connection: undefined, item: undefined, tab: undefined });
  void load();
}

const statusIcons = { "authorizing": "i-lucide-clock-3", "connected": "", "failed": "i-lucide-circle-alert", "signed-out": "i-lucide-log-out" } as const;
const statusText = { error: "text-error", info: "text-info", success: "text-success", warning: "text-warning" } as const;

onMounted(() => {
  void load();
});
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <div class="mcp-client-layout grid grid-cols-1 gap-4">
    <aside class="grid content-start gap-1" aria-label="MCP connections">
      <div class="flex items-center gap-2 px-2 pb-1">
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-muted">Connections</span>
        <ConsoleTooltip text="Connect to a server">
          <Button aria-label="Connect to a server" data-variant="ghost" data-size="xs" data-square @click="connect()"><Icon name="i-lucide-plus" data-slot="leadingIcon" /></Button>
        </ConsoleTooltip>
      </div>
      <template v-if="loading && !overview">
        <div v-for="index in 4" :key="index" data-slot="skeleton" aria-hidden="true" class="my-0.5 h-11 rounded-md" />
      </template>
      <template v-for="group in groups" v-else :key="group.url">
        <p class="vitehub-console__section-heading flex min-w-0 items-center gap-2" :title="group.url">
          <span class="min-w-0 truncate">{{ group.title }}</span>
          <span v-if="group.candidate" class="vitehub-console__section-hint shrink-0">Your app</span>
        </p>
        <Button
          v-for="connection in group.connections"
          :key="connection.id"
          type="button"
          class="vitehub-console__section-link is-detailed"
          :aria-current="selected?.id === connection.id ? 'true' : undefined"
          @click="open(connection)"
        >
          <ConsoleAvatar :src="connection.identity?.picture" :alt="consoleMcpAccount(connection).primary" :text="consoleInitials(consoleMcpAccount(connection).primary)" size="xs" />
          <span class="grid min-w-0 flex-1 text-start">
            <span class="truncate">{{ consoleMcpAccount(connection).primary }}</span>
            <span v-if="consoleMcpAccount(connection).secondary" class="truncate text-xs font-normal text-dimmed">{{ consoleMcpAccount(connection).secondary }}</span>
          </span>
          <Icon v-if="statusIcons[connection.status]" :name="statusIcons[connection.status]" class="size-3.5 shrink-0" :class="statusText[consoleMcpStatus[connection.status].color]" aria-hidden="true" />
          <span v-else class="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
          <span class="sr-only">{{ consoleMcpStatus[connection.status].label }}</span>
        </Button>
        <Button
          v-if="!(group.candidate?.auth === 'console' && group.connections.length)"
          type="button"
          class="vitehub-console__section-link text-dimmed"
          @click="connect({ another: group.connections.length > 0, server: group.url })"
        >
          <Icon :name="group.connections.length ? 'i-lucide-user-plus' : 'i-lucide-plug'" class="vitehub-console__section-icon" aria-hidden="true" />
          <span class="truncate font-normal">{{ group.connections.length ? "Add an account" : "Connect" }}</span>
        </Button>
      </template>
    </aside>

    <section id="mcp-client" class="flex min-h-0 min-w-0 flex-col rounded-lg border border-default" aria-label="Selected connection">
      <ConsoleMcpConnectionView
        v-if="selected"
        :key="selected.id"
        v-model:tab="tab"
        v-model:item="item"
        :connection="selected"
        :peers
        @changed="load"
        @connection="update"
        @disconnected="disconnected"
      />
      <ConsoleState v-else-if="error" :error title="Couldn't load MCP connections" :retry="load" />
      <div v-else-if="loading && !overview" class="mx-auto grid w-full max-w-xl gap-3 p-6" aria-busy="true">
        <div data-slot="skeleton" aria-hidden="true" class="h-6 w-56" />
        <div data-slot="skeleton" aria-hidden="true" class="h-16 w-full" />
      </div>
      <ConsoleState
        v-else
        section="mcp-client"
        :docs="`${consoleDocsBase}/console/mcp-client`"
        icon="i-lucide-plug"
        title="Connect to an MCP server"
        description="The Console connects from the server as you, with OAuth or a token, and keeps every token on the server. Your connections work in every app. Connect again as other accounts to compare what each one sees."
        :actions="[{ label: 'Connect', icon: 'i-lucide-plus', onClick: () => connect() }]"
      >
        <ul v-if="overview?.servers.length" class="grid w-full max-w-md gap-2 text-start">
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
    </section>
  </div>

  <ConsoleMcpConnect
    v-model:open="connectOpen"
    :preset="connectPreset"
    :servers="overview?.servers ?? []"
    @connected="connected"
  />
</template>

<style scoped>
.mcp-client-layout {
  min-height: 32rem;
}

@media (width >= 64rem) {
  .mcp-client-layout {
    grid-template-columns: 17rem minmax(0, 1fr);
  }
}
</style>
