<script setup lang="ts">
import { consoleInitials } from "../client/format";
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";

import { consoleMcpAccount, consoleMcpEndpoint, consoleMcpStatus, groupConsoleMcpConnections, requestConsoleMcp } from "../client/mcp-client";
import { consoleDocsBase } from "../sections";
import ConsoleMcpConnect from "./console-mcp-connect.vue";
import ConsoleMcpConnectionView from "./console-mcp-connection.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleMenu from "./console-menu.vue";
import ConsoleMcpItems from "./console-mcp-items.vue";
import ConsolePopover from "./console-popover.vue";

import type { ConsoleMcpConnection, ConsoleMcpOverview } from "../mcp-client";
import ConsoleAvatar from "./console-avatar.vue";

const overview = ref<ConsoleMcpOverview>();
const loading = ref(true);
const error = ref<unknown>();
const switching = ref(false);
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
const account = computed(() => selected.value && consoleMcpAccount(selected.value));
const serverTitle = computed(() => groups.value.find(group => group.url === selected.value?.url)?.title);
const views = [
  { icon: "i-lucide-wrench", label: "Tools", value: "tools" },
  { icon: "i-lucide-message-square-text", label: "Prompts", value: "prompts" },
  { icon: "i-lucide-file-text", label: "Resources", value: "resources" },
  { icon: "i-lucide-book-open", label: "Skills", value: "skills" },
  { icon: "i-lucide-server", label: "Server", value: "server" },
  { icon: "i-lucide-heart-pulse", label: "Doctor", value: "doctor" },
] as const;

function viewKind({ value }: typeof views[number]) {
  return value === "doctor" ? "tools" : value;
}

const available = computed(() => {
  const capabilities = selected.value?.server?.capabilities;
  return views.filter((view) => {
    const kind = viewKind(view);
    if (kind === "server") return true;
    if (selected.value?.status !== "connected") return false;
    return !capabilities || capabilities[kind === "skills" ? "resources" : kind];
  });
});
const active = computed(() => available.value.find(view => view.value === queryValue("tab")) ?? available.value[0]!);
const kind = computed(() => viewKind(active.value));
const explorer = useTemplateRef("explorer");
const menu = computed(() => available.value.map(view => ({
  ...view,
  active: view === active.value,
  onSelect: () => {
    if (view !== active.value) setQuery({ item: viewKind(view) === kind.value ? item.value : undefined, tab: view.value });
  },
})));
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
  switching.value = false;
  if (connection.id !== selected.value?.id) setQuery({ connection: connection.id, item: undefined });
}

function connect(preset?: { another?: boolean, server: string }): void {
  switching.value = false;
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
  <section id="mcp-client" class="@container/mcp flex min-h-0 flex-1 flex-col" aria-label="MCP client">
    <div v-if="selected && account" class="flex min-h-0 flex-1 flex-col @4xl/mcp:flex-row">
      <aside class="flex shrink-0 items-center gap-2 border-b border-default bg-muted px-2 py-1 @4xl/mcp:w-56 @4xl/mcp:flex-col @4xl/mcp:items-stretch @4xl/mcp:border-e @4xl/mcp:border-b-0" aria-label="Selected connection">
        <ConsolePopover v-model:open="switching" align="start" content-class="w-80 max-h-(--available-height) max-w-(--available-width) overflow-y-auto">
          <Button
            type="button"
            class="vitehub-console__section-link is-detailed flex-1 text-start @4xl/mcp:flex-none"
            :aria-label="`Switch connection, ${serverTitle}, ${account.primary}, ${consoleMcpStatus[selected.status].label}`"
          >
            <ConsoleAvatar :src="selected.identity?.picture" :alt="account.primary" :text="consoleInitials(account.primary)" size="sm" />
            <span class="grid min-w-0 flex-1">
              <span class="truncate text-highlighted">{{ serverTitle }}</span>
              <span class="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted">
                <span class="size-1.5 shrink-0 rounded-full bg-current" :class="statusText[consoleMcpStatus[selected.status].color]" aria-hidden="true" />
                <span class="truncate">{{ account.primary }}</span>
              </span>
            </span>
            <Icon name="i-lucide-chevrons-up-down" class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          </Button>
          <template #content>
            <aside class="grid grid-cols-1 content-start gap-1 p-1.5" aria-label="MCP connections">
              <template v-for="group in groups" :key="group.url">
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
                  class="vitehub-console__section-link text-muted pointer-coarse:min-h-11"
                  @click="connect({ another: group.connections.length > 0, server: group.url })"
                >
                  <Icon :name="group.connections.length ? 'i-lucide-user-plus' : 'i-lucide-plug'" class="vitehub-console__section-icon" aria-hidden="true" />
                  <span class="truncate font-normal">{{ group.connections.length ? "Add an account" : "Connect" }}</span>
                </Button>
              </template>
              <Button type="button" class="vitehub-console__section-link mt-1 pointer-coarse:min-h-11" @click="connect()">
                <Icon name="i-lucide-plus" class="vitehub-console__section-icon" aria-hidden="true" />
                Connect to a server
              </Button>
            </aside>
          </template>
        </ConsolePopover>
        <ConsoleMenu :items="menu" :content="{ align: 'end' }" :ui="{ item: 'pointer-coarse:min-h-11 pointer-coarse:items-center' }">
          <Button type="button" data-variant="ghost" data-size="sm" class="min-h-11 shrink-0 @4xl/mcp:hidden" :aria-label="`Choose view, ${active.label}`">
            <Icon :name="active.icon" data-slot="leadingIcon" />
            <span data-slot="label">{{ active.label }}</span>
            <Icon name="i-lucide-chevron-down" data-slot="trailingIcon" />
          </Button>
        </ConsoleMenu>
        <nav class="hidden min-h-0 content-start gap-0.5 overflow-y-auto @4xl/mcp:grid" aria-label="Connection views" data-motion-press="none">
          <div v-for="view in menu" :key="view.value" :class="{ 'mt-2 border-t border-default pt-2': view.value === 'server' }">
            <Button type="button" class="vitehub-console__section-link w-full pointer-coarse:min-h-11" :aria-current="view.active ? 'page' : undefined" @click="view.onSelect">
              <Icon :name="view.icon" class="vitehub-console__section-icon" aria-hidden="true" />
              <span>{{ view.label }}</span>
              <span v-if="view.value === 'doctor' && explorer?.findings" class="vitehub-console__pill ms-auto">
                {{ explorer.findings }} <span class="sr-only">{{ explorer.findings === 1 ? "finding" : "findings" }}</span>
              </span>
            </Button>
          </div>
        </nav>
      </aside>

      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <ConsoleMcpConnectionView
          v-if="kind === 'server'"
          :key="selected.id"
          :connection="selected"
          @changed="load"
          @connection="update"
          @disconnected="disconnected"
        />
        <ConsoleMcpItems
          v-else
          ref="explorer"
          :key="`${selected.id}:${kind}`"
          v-model:selected="item"
          :connection="selected"
          :doctor="active.value === 'doctor'"
          :kind="kind"
          :peers="peers"
          @connection="update"
          @failed="load"
        />
      </div>
    </div>
    <div v-else class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ConsoleState v-if="error" :error title="Couldn't load MCP connections" :retry="load" />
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
    </div>
  </section>

  <ConsoleMcpConnect
    v-model:open="connectOpen"
    :preset="connectPreset"
    :servers="overview?.servers ?? []"
    @connected="connected"
  />
</template>
