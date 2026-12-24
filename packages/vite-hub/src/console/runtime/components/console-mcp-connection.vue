<script setup lang="ts">
import { consoleInitials, consoleTimeOfDay } from "../client/format";
import { Button } from "@ui-sdk/vue/button";
import { Status } from "@vite-hub/ui";
import { computed, ref } from "vue";

import { consoleMcpAccount, consoleMcpAuthLabels, consoleMcpEndpoint, consoleMcpStatus, requestConsoleMcp } from "../client/mcp-client";
import { useConsoleToast } from "../client/toast";
import ConsoleState from "./console-state.vue";

import type { ConsoleMcpConnection } from "../mcp-client";
import type { ConsoleProperty } from "./console-facts";
import ConsolePropertyList from "./console-property-list.vue";
import ConsoleSection from "./console-section.vue";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleBadge from "./console-badge.vue";
import ConsoleAvatar from "./console-avatar.vue";

const props = defineProps<{
  connection: ConsoleMcpConnection;
}>();

const emit = defineEmits<{
  changed: [];
  connection: [connection: ConsoleMcpConnection];
}>();

const toast = useConsoleToast();
const busy = ref(false);
const actionError = ref<unknown>();

const account = computed(() => consoleMcpAccount(props.connection));
const serverTitle = computed(() => props.connection.server?.title ?? props.connection.server?.name ?? consoleMcpEndpoint(props.connection.url));
const status = computed(() => consoleMcpStatus[props.connection.status]);
const needsSignIn = computed(() => props.connection.auth === "oauth" && props.connection.status !== "connected");
const expires = computed(() => {
  const value = props.connection.grant?.expiresAt;
  if (!value) return undefined;
  const time = consoleTimeOfDay(value);
  return Date.parse(value) < Date.now() ? `Expired at ${time}` : `Expires at ${time}`;
});
const serverRows = computed(() => {
  const { grant, identity, server, url } = props.connection;
  const rows: { label: string, mono?: boolean, value?: string }[] = [
    { label: "Endpoint", mono: true, value: url },
    { label: "Version", value: server?.version },
    { label: "Protocol", mono: true, value: server?.protocolVersion ?? "—" },
    { label: "Session", mono: true, value: props.connection.session ? `…${props.connection.session}` : server ? "Stateless" : "—" },
    { label: "Sign-in", value: [consoleMcpAuthLabels[props.connection.auth], grant?.refreshable ? "refreshes" : undefined, expires.value?.toLowerCase()].filter(Boolean).join(" · ") },
    { label: "Description", value: server?.description },
    { label: "Website", value: server?.websiteUrl },
    { label: "Capabilities", value: server ? Object.entries(server.capabilities).filter(([, on]) => on).map(([name]) => name).join(", ") || "None" : undefined },
    { label: "Authorization server", mono: true, value: grant?.issuer },
    { label: "Scopes", mono: true, value: grant?.scopes.join(" ") || undefined },
    { label: "Account id", mono: true, value: identity?.subject },
  ];
  return rows.filter((row): row is ConsoleProperty => Boolean(row.value));
});

async function reconnect(prompt?: "login"): Promise<void> {
  busy.value = true;
  actionError.value = undefined;
  try {
    const result = await requestConsoleMcp("mcp-client.reconnect", { id: props.connection.id, ...(prompt ? { prompt } : {}) });
    if (result.authorizationUrl) {
      window.location.assign(result.authorizationUrl);
      return;
    }
    emit("connection", result.connection);
    toast.show({ title: "New MCP session started" });
  }
  catch (cause) {
    actionError.value = cause;
    emit("changed");
  }
  finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <div class="vitehub-console-page grid shrink-0 grid-cols-1 gap-4 sm:gap-6 [&>*]:max-w-3xl">
      <section class="grid grid-cols-1 gap-4" aria-label="Connection">
        <h2 class="text-lg font-semibold text-highlighted">{{ serverTitle }}</h2>
        <div class="flex min-w-0 items-center gap-3">
          <ConsoleAvatar :src="connection.identity?.picture" :alt="account.primary" :text="consoleInitials(account.primary)" size="lg" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold text-highlighted">{{ account.primary }}</p>
            <p v-if="account.secondary" class="truncate text-xs text-muted">{{ account.secondary }}</p>
          </div>
          <ConsoleBadge :color="status.color" size="sm" class="shrink-0">
            <Status :tone="status.color" :label="status.label" />
          </ConsoleBadge>
          <Button
            v-if="needsSignIn"
            data-variant="solid"
            data-size="sm"
            :disabled="busy"
            :aria-busy="busy || undefined"
            @click="reconnect()"
          >
            <Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" />
            <Icon v-else name="i-lucide-log-in" data-slot="leadingIcon" />
            <span data-slot="label">Sign in again</span>
          </Button>
          <ConsoleTooltip v-else text="Start a new MCP session">
            <Button aria-label="Start a new MCP session" data-variant="ghost" data-size="sm" data-square :disabled="busy" :aria-busy="busy || undefined" @click="reconnect()"><Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </div>
        <ConsolePropertyList :items="serverRows" aria-label="Connection details" />
        <ConsoleState v-if="actionError" compact :error="actionError" title="That didn't work" />
        <div v-else-if="connection.error && connection.status !== 'connected'" role="status" class="flex flex-wrap items-center gap-2 rounded-md bg-elevated/50 px-3 py-2 text-[13px]">
          <Icon name="i-lucide-circle-alert" class="size-4 shrink-0 text-warning" aria-hidden="true" />
          <span class="min-w-0 flex-1 text-pretty text-muted">{{ connection.error }}</span>
        </div>
      </section>

      <div class="grid grid-cols-1 gap-6">
        <ConsoleSection v-if="connection.server?.instructions" :level="3" title="Instructions">
          <p class="text-sm break-words whitespace-pre-wrap">{{ connection.server.instructions }}</p>
        </ConsoleSection>
        <p class="text-pretty text-xs text-muted">The Console keeps your tokens on the server.</p>
      </div>
    </div>
  </div>
</template>
