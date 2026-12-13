<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { useEventListener } from "@vueuse/core";
import { computed, onMounted, ref, shallowRef } from "vue";

import type { ConsoleMcpConnection } from "../client/account";
import { listConsoleMcpConnections, revokeConsoleMcpConnection } from "../client/account";
import { useConsoleProjects } from "../client/project-session";
import { useConsoleToast } from "../client/toast";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleSettingsCard from "./console-settings-card.vue";
import ConsoleSettingsValue from "./console-settings-value.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import Icon from "./console-icon.vue";

const toast = useConsoleToast();
const mcpUrl = `${useConsoleProjects().pageOrigin}/mcp/account`;
const prompt = `Add the vitehub HTTP MCP server at ${mcpUrl}. Let me sign in with OAuth, then run whoami.`;
const adding = ref(false);
const connections = shallowRef<ConsoleMcpConnection[]>();
const loadProblem = ref(false);
const revoking = ref<ConsoleMcpConnection>();
const revokeBusy = ref(false);
const loading = computed(() => !connections.value && !loadProblem.value);
const connected = computed(() => Boolean(connections.value?.length));
const showSetup = computed(() => !loading.value && (!connected.value || adding.value));
const revokeOpen = computed({
  get: () => revoking.value !== undefined,
  set: (value: boolean) => {
    if (!value && !revokeBusy.value) revoking.value = undefined;
  },
});

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
let latestLoad = 0;

async function load(): Promise<void> {
  const request = ++latestLoad;
  try {
    const list = await listConsoleMcpConnections();
    if (request !== latestLoad) return;
    if (list.length !== connections.value?.length) adding.value = false;
    connections.value = list;
    loadProblem.value = false;
  }
  catch {
    if (request === latestLoad) loadProblem.value = true;
  }
}

onMounted(load);
useEventListener(window, "focus", () => {
  if (showSetup.value && !revokeBusy.value) void load();
});

function label(connection: ConsoleMcpConnection | undefined): string {
  return connection?.name || "MCP client";
}

function detail(connection: ConsoleMcpConnection): string {
  if (connection.lastUsedAt) return `Last used ${dateFormat.format(connection.lastUsedAt)}`;
  return connection.connectedAt ? `Connected ${dateFormat.format(connection.connectedAt)}` : "Connected";
}

async function revoke(): Promise<void> {
  const connection = revoking.value;
  if (!connection || revokeBusy.value) return;
  revokeBusy.value = true;
  try {
    await revokeConsoleMcpConnection(connection.clientId);
    toast.show({ title: `${label(connection)} disconnected` });
    revoking.value = undefined;
    await load();
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "The client was not disconnected. Try again." });
  }
  revokeBusy.value = false;
}
</script>

<template>
  <ConsoleSettingsCard :title="connected ? 'Connected AI tools' : 'Connect your AI'">
    <ul v-if="loading" class="vitehub-account-list" aria-hidden="true">
      <li class="vitehub-account-list__row">
        <span class="vitehub-account-icon block shrink-0 rounded-md bg-elevated" />
        <span class="grid min-w-0 flex-1 gap-1.5 py-0.5">
          <span class="block h-3.5 w-24 rounded bg-elevated" />
          <span class="block h-3 w-full max-w-56 rounded bg-elevated" />
        </span>
      </li>
    </ul>
    <ul v-else-if="connected" class="vitehub-account-list">
      <li v-for="connection in connections" :key="connection.clientId" class="vitehub-account-list__row flex-wrap">
        <Icon name="i-lucide-plug" class="vitehub-account-icon shrink-0 text-muted max-sm:hidden" aria-hidden="true" />
        <span class="grid min-w-0 grow basis-36 wrap-anywhere">
          <span class="text-sm font-medium text-highlighted">{{ label(connection) }}</span>
          <span class="text-xs text-muted">{{ detail(connection) }}</span>
        </span>
        <ConsoleTooltip text="Disconnect">
          <Button class="vitehub-account-row-action" :aria-label="`Disconnect ${label(connection)}`" data-variant="ghost" data-size="xs" data-square @click="revoking = connection"><Icon name="i-lucide-unplug" data-slot="leadingIcon" /></Button>
        </ConsoleTooltip>
      </li>
    </ul>
    <div v-if="loadProblem" role="alert" class="flex items-center gap-2 text-sm text-error" :class="{ 'mt-3': connected }">
      The connections did not load.
      <Button data-variant="ghost" data-size="xs" @click="load()"><span data-slot="label">Retry</span></Button>
    </div>
    <Button v-if="connected" class="mt-3" data-variant="outline" data-size="sm" :aria-expanded="adding" @click="adding = !adding">
      <Icon :name="adding ? 'i-lucide-minus' : 'i-lucide-plus'" data-slot="leadingIcon" />
      <span data-slot="label">{{ adding ? "Hide setup" : "Connect another" }}</span>
    </Button>
    <ConsoleCopyPrompt v-if="showSetup" :class="{ 'mt-4': connected || loadProblem }" :prompt by-hand="Add the URL by hand">
      <p class="text-sm text-pretty text-muted">Add this HTTP server in your agent’s MCP settings, then sign in.</p>
      <ConsoleSettingsValue label="MCP server URL" :value="mcpUrl" mono wrap copy />
    </ConsoleCopyPrompt>

    <div class="ui-sdk contents">
      <Dialog v-model:open="revokeOpen">
        <DialogBackdrop class="bg-black/40 dark:bg-black/60" />
        <DialogContent class="bg-default text-sm text-default">
          <DialogTitle>Disconnect {{ label(revoking) }}?</DialogTitle>
          <DialogDescription>It will lose access to your ViteHub account. You can connect it again later.</DialogDescription>
          <div data-slot="dialog-footer">
            <Button data-variant="outline" :disabled="revokeBusy" @click="revoking = undefined">Cancel</Button>
            <Button data-variant="destructive" :disabled="revokeBusy" @click="revoke">
              <Icon v-if="revokeBusy" name="i-lucide-loader-circle" data-slot="spinner" class="size-4 shrink-0" aria-hidden="true" />
              Disconnect
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  </ConsoleSettingsCard>
</template>
