<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, watch } from "vue";

import { consoleMcpEndpoint, requestConsoleMcp } from "../client/mcp-client";
import { projectAppUrl } from "../client/project";
import ConsoleCheckbox from "./console-checkbox.vue";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleRadioGroup from "./console-radio-group.vue";
import ConsoleState from "./console-state.vue";

import type { ConsoleMcpCandidate, ConsoleMcpConnection } from "../mcp-client";
import ConsoleDialog from "./console-dialog.vue";

const props = defineProps<{
  preset?: { another?: boolean, server: string };
  servers: readonly ConsoleMcpCandidate[];
  sharedSession: boolean;
}>();

const emit = defineEmits<{ connected: [connection: ConsoleMcpConnection] }>();
const open = defineModel<boolean>("open", { required: true });

const server = ref("");
const method = ref<"oauth" | "token">("oauth");
const another = ref(false);
const token = ref("");
const label = ref("");
const pending = ref(false);
const error = ref<unknown>();

const appOrigin = new URL(projectAppUrl("/"), window.location.href).origin;
const sameOrigin = computed(() => {
  try {
    return new URL(server.value.trim() || "/", appOrigin).origin === appOrigin;
  }
  catch {
    return false;
  }
});
const anotherBlocked = computed(() => props.sharedSession && sameOrigin.value);
const usesSession = computed(() => {
  try {
    const url = new URL(server.value.trim(), appOrigin).href;
    return props.servers.some(candidate => candidate.auth === "console" && candidate.url === url);
  }
  catch {
    return false;
  }
});
const methods = [
  { description: "Sign in at the server's authorization server. A server without sign-in connects at once.", label: "OAuth", value: "oauth" },
  { description: "Paste a personal API key or another bearer token.", label: "Token", value: "token" },
];
const canSubmit = computed(() => Boolean(server.value.trim()) && (usesSession.value || method.value === "oauth" || Boolean(token.value.trim())));

watch(open, (isOpen) => {
  if (!isOpen) return;
  server.value = props.preset?.server ?? props.servers[0]?.url ?? "";
  method.value = "oauth";
  another.value = Boolean(props.preset?.another) && !anotherBlocked.value;
  token.value = "";
  label.value = "";
  error.value = undefined;
}, { immediate: true });

async function submit(): Promise<void> {
  if (!canSubmit.value || pending.value) return;
  pending.value = true;
  error.value = undefined;
  try {
    const result = await requestConsoleMcp("mcp-client.connect", {
      server: server.value.trim(),
      ...(label.value.trim() ? { label: label.value.trim() } : {}),
      ...(usesSession.value ? {} : method.value === "token" ? { token: token.value.trim() } : another.value && !anotherBlocked.value ? { prompt: "login" } : {}),
    });
    if (result.authorizationUrl) {
      window.location.assign(result.authorizationUrl);
      return;
    }
    emit("connected", result.connection);
    open.value = false;
  }
  catch (cause) {
    error.value = cause;
  }
  pending.value = false;
}
</script>

<template>
  <ConsoleDialog v-model:open="open" title="Connect to an MCP server" description="The Console connects from the server, as you. Tokens stay on the server." :ui="{ content: 'sm:max-w-[520px]' }">
    <template #body>
      <form id="vitehub-mcp-connect" class="grid gap-5" @submit.prevent="submit">
        <ConsoleField label="Server" description="The Streamable HTTP endpoint, or a path on this app." required>
          <ConsoleInput
            v-model="server"
            class="w-full"
            autocomplete="off"
            placeholder="https://example.com/mcp or /mcp"
            spellcheck="false"
            input-class="font-mono"
          />
          <div v-if="servers.length" class="mt-2 flex flex-wrap items-center gap-1.5">
            <span class="text-xs text-dimmed">This app:</span>
            <Button
              v-for="candidate in servers"
              :key="candidate.url"
              :class="server === candidate.url ? 'bg-elevated' : undefined"
              :aria-pressed="server === candidate.url"
              data-variant="outline"
              data-size="xs"
              @click="server = candidate.url"
            >
              <span data-slot="label">{{ `${candidate.label} · ${consoleMcpEndpoint(candidate.url)}` }}</span>
            </Button>
          </div>
        </ConsoleField>

        <p v-if="usesSession" class="text-sm text-muted">
          ViteHub MCP uses your Console session. It acts as you, with the tools of your Console sections, and the Console keeps no token for it.
        </p>
        <ConsoleField v-else label="Sign in with">
          <ConsoleRadioGroup v-model="method" :items="methods" variant="card" orientation="horizontal" fieldset-class="grid gap-2 sm:grid-cols-2" item-class="items-start" />
        </ConsoleField>

        <ConsoleCheckbox
          v-if="!usesSession && method === 'oauth'"
          v-model="another"
          :disabled="anotherBlocked"
          label="Sign in as someone else"
          :description="anotherBlocked
            ? 'This app’s sign-in is also the Console’s, so signing in as someone else here would sign the Console in as them. Use their token instead.'
            : 'The authorization server shows its sign-in even when this browser is signed in.'"
        />
        <ConsoleField v-else-if="!usesSession" label="Bearer token" description="Sent in the Authorization header. The Console never shows it again." required>
          <ConsoleInput v-model="token" class="w-full" type="password" autocomplete="off" spellcheck="false" input-class="font-mono" />
        </ConsoleField>

        <ConsoleField v-if="!usesSession" label="Name" description="Optional. A sign-in names the connection after its account.">
          <ConsoleInput v-model="label" class="w-full" maxlength="80" :placeholder="method === 'token' ? 'Lucía (API key)' : undefined" />
        </ConsoleField>

        <div aria-live="polite">
          <ConsoleState v-if="error" compact :error="error" title="Couldn't connect" />
        </div>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="ghost" data-size="sm" @click="open = false"><span data-slot="label">Cancel</span></Button>
        <Button form="vitehub-mcp-connect" data-variant="solid" data-size="sm" type="submit" :disabled="!canSubmit || pending" :aria-busy="pending || undefined"><Icon v-if="pending" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ method === 'oauth' && !usesSession ? 'Continue' : 'Connect' }}</span></Button>
      </div>
    </template>
  </ConsoleDialog>
</template>
