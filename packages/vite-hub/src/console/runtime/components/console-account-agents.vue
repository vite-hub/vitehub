<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { computed, onMounted, ref, shallowRef } from "vue";

import type { ConsoleMcpConnection } from "../client/account";
import { listConsoleMcpConnections, revokeConsoleMcpConnection } from "../client/account";
import { useConsoleToast } from "../client/toast";
import ConsoleAccountAgentSetup from "./console-account-agent-setup.vue";
import ConsoleSettingsCard from "./console-settings-card.vue";
import Icon from "./console-icon.vue";

const toast = useConsoleToast();
const connections = shallowRef<ConsoleMcpConnection[]>();
const loadProblem = ref(false);
const revoking = ref<ConsoleMcpConnection>();
const revokeBusy = ref(false);
const connected = computed(() => Boolean(connections.value?.length));
const revokeOpen = computed({
  get: () => revoking.value !== undefined,
  set: (value: boolean) => {
    if (!value && !revokeBusy.value) revoking.value = undefined;
  },
});

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

async function load(): Promise<void> {
  try {
    connections.value = await listConsoleMcpConnections();
    loadProblem.value = false;
  }
  catch {
    loadProblem.value = true;
  }
}

onMounted(load);

function label(connection: ConsoleMcpConnection | undefined): string {
  return connection?.name || "MCP client";
}

function detail(connection: ConsoleMcpConnection): string {
  const used = connection.lastUsedAt ?? connection.connectedAt;
  return used ? `Connected · Last used ${dateFormat.format(new Date(used))}` : "Connected";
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
  <ConsoleSettingsCard title="Connect your AI" heading-id="connect-ai" description="Paste this prompt into your coding agent, then sign in with your Console account.">
    <ConsoleAccountAgentSetup />
    <h3 class="mt-5 text-sm font-medium text-highlighted">Connected agents</h3>
    <ul v-if="!connections && !loadProblem" class="vitehub-account-list" aria-hidden="true">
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
        <span class="ui-sdk contents">
          <Button data-variant="ghost" data-size="sm" class="ml-auto pointer-coarse:min-h-11" :aria-label="`Disconnect ${label(connection)}`" @click="revoking = connection">Disconnect</Button>
        </span>
      </li>
    </ul>
    <p v-else-if="!loadProblem" class="mt-1 text-sm text-muted">No agents connected yet.</p>
    <div v-if="loadProblem" role="alert" class="flex items-center gap-2 text-sm text-error">
      The MCP connections did not load.
      <span class="ui-sdk contents">
        <Button data-variant="ghost" data-size="sm" @click="load()">Retry</Button>
      </span>
    </div>

    <div class="ui-sdk contents">
      <Dialog v-model:open="revokeOpen">
        <DialogBackdrop class="bg-black/40 dark:bg-black/60" />
        <DialogContent class="bg-default text-sm text-default">
          <DialogTitle>Disconnect {{ label(revoking) }}?</DialogTitle>
          <DialogDescription>This agent will lose access to the ViteHub MCP. You can connect it again with the prompt.</DialogDescription>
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

<style>
#connect-ai {
  scroll-margin-top: 2rem;
}
</style>
