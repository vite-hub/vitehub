<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle, CopyButton } from "@vite-hub/ui";
import { computed, onMounted, ref, shallowRef, watch } from "vue";

import type { ConsoleApiKey } from "../client/account";
import { createConsoleApiKey, listConsoleApiKeys, revokeConsoleApiKey } from "../client/account";
import { consoleProjectDisplayName, useConsoleProjects } from "../client/project-session";
import { consoleLoginCommand, consoleLoginPrompt } from "../client/prompts/empty";
import { useConsoleToast } from "../client/toast";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleField from "./console-field.vue";
import ConsoleSettingsCard from "./console-settings-card.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);
const team = computed(() => account.value?.teams.find(item => item.id === account.value?.teamId));
const teamProjects = computed(() => (account.value?.projects ?? []).map(project => ({ label: consoleProjectDisplayName(project), value: project.id })));

const keys = shallowRef<ConsoleApiKey[]>();
const loadProblem = ref(false);
const creating = ref(false);
const name = ref("");
const scope = ref<string[]>([]);
const days = ref(90);
const createBusy = ref(false);
const createProblem = ref<string>();
const created = ref<string>();
const revoking = ref<ConsoleApiKey>();
const revokeBusy = ref(false);

const loginCommand = consoleLoginCommand(window.location.origin);
const loginPrompt = consoleLoginPrompt(window.location.origin);

const lifetimes = [{ label: "30 days", value: 30 }, { label: "90 days", value: 90 }, { label: "1 year", value: 365 }];
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

async function load(): Promise<void> {
  try {
    keys.value = await listConsoleApiKeys();
    loadProblem.value = false;
  }
  catch {
    loadProblem.value = true;
  }
}

onMounted(load);

watch(creating, (value) => {
  if (value) return;
  name.value = "";
  scope.value = [];
  days.value = 90;
  createProblem.value = undefined;
  createBusy.value = false;
  created.value = undefined;
});

async function create(): Promise<void> {
  if (createBusy.value) return;
  createBusy.value = true;
  createProblem.value = undefined;
  try {
    const answer = await createConsoleApiKey({ name: name.value, days: days.value, ...(scope.value.length ? { projectIds: scope.value } : {}) });
    created.value = answer.key;
    await load();
  }
  catch (error) {
    createProblem.value = error instanceof Error ? error.message : "The key was not made. Try again.";
  }
  createBusy.value = false;
}

function copyCommandFailed(): void {
  toast.show({ title: "The browser blocked the clipboard. Select the command and copy it." });
}

function copyKeyFailed(): void {
  toast.show({ title: "The browser blocked the clipboard. Select the key and copy it." });
}

async function revoke(): Promise<void> {
  const key = revoking.value;
  if (!key || revokeBusy.value) return;
  revokeBusy.value = true;
  try {
    await revokeConsoleApiKey(key.id);
    toast.show({ title: "API key revoked" });
    revoking.value = undefined;
    await load();
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "The key was not revoked. Try again." });
  }
  revokeBusy.value = false;
}

function access(key: ConsoleApiKey): string {
  const scopeLabel = key.projectIds ? `${key.projectIds.length} ${key.projectIds.length === 1 ? "project" : "projects"}` : "All projects";
  return key.accountWide ? `Every team · ${scopeLabel} · Default team ${key.team.name}` : `${key.team.name} · ${scopeLabel}`;
}

function lifetime(key: ConsoleApiKey): string {
  const expiry = key.expiresAt <= Date.now() ? "Expired" : `Expires ${dateFormat.format(new Date(key.expiresAt))}`;
  const used = key.lastUsedAt ? `Last used ${dateFormat.format(new Date(key.lastUsedAt))}` : "Never used";
  return `${expiry} · ${used}`;
}
</script>

<template>
  <ConsoleSettingsCard title="API keys" description="A key acts as you, for the CLI and for CI. A key that you make here acts in one team. The key of the CLI sign-in acts in every team that you are in." heading-id="vitehub-settings-api-keys">
    <p v-if="keys && !keys.length" class="text-sm text-pretty text-muted">No API keys yet. Create one for CI, or sign the CLI in with the command below.</p>
    <ul v-else-if="!loadProblem || keys" class="vitehub-account-list">
      <template v-if="!keys && !loadProblem">
        <li class="vitehub-account-list__row" aria-hidden="true">
          <div data-slot="skeleton" aria-hidden="true" class="vitehub-account-icon shrink-0" />
          <span class="grid flex-1 gap-1.5 py-0.5">
            <div data-slot="skeleton" aria-hidden="true" class="h-3.5 w-24" />
            <div data-slot="skeleton" aria-hidden="true" class="h-3 w-56" />
          </span>
        </li>
      </template>
      <li v-for="key in keys ?? []" :key="key.id" class="vitehub-account-list__row">
        <Icon name="i-lucide-key-square" class="vitehub-account-icon shrink-0 text-muted" aria-hidden="true" />
        <span class="grid min-w-0 flex-1">
          <span class="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
            <span class="truncate text-sm font-medium text-highlighted">{{ key.name }}</span>
            <code class="shrink-0 font-mono text-xs text-muted">{{ key.start }}…</code>
          </span>
          <span class="grid text-xs text-muted sm:flex sm:flex-wrap sm:gap-x-1">
            <span>{{ access(key) }}</span>
            <span class="sm:before:me-1 sm:before:content-['·']">{{ lifetime(key) }}</span>
          </span>
        </span>
        <ConsoleTooltip text="Revoke key">
          <Button class="vitehub-account-row-action" :aria-label="`Revoke the API key ${key.name}`" data-variant="ghost" data-size="xs" data-square @click="revoking = key"><Icon name="i-lucide-trash-2" data-slot="leadingIcon" /></Button>
        </ConsoleTooltip>
      </li>
    </ul>
    <div v-if="loadProblem" role="alert" class="flex items-center gap-2 text-sm text-error">
      The API keys did not load.
      <Button data-variant="ghost" data-size="xs" @click="load()"><span data-slot="label">Retry</span></Button>
    </div>
    <div class="mt-5 grid gap-2">
      <p class="text-sm text-pretty text-muted">The CLI makes its own key when it signs in.</p>
      <ConsoleCopyPrompt :prompt="loginPrompt">
        <CodeBlock size="sm">
          <CodeBlockHeader>
            <CodeBlockTitle>Run in a terminal</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton :value="loginCommand" aria-label="Copy command" color="neutral" @error="copyCommandFailed" />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent>{{ loginCommand }}</CodeBlockContent>
        </CodeBlock>
      </ConsoleCopyPrompt>
    </div>
    <template v-if="team" #headerAction>
      <Button class="pointer-coarse:min-h-11" data-variant="outline" data-size="sm" @click="creating = true"><Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Create key</span></Button>
    </template>

    <ConsoleDialog
      v-model:open="creating"
      :title="created ? 'Copy your API key' : 'Create API key'"
      :description="created ? 'This is the only time the Console shows it. Store it in a password manager or a CI secret.' : `It acts as you in ${team?.name ?? 'this team'}.`"
      :dismissible="!createBusy"
    >
      <template #body>
        <div v-if="created" class="flex gap-2">
          <ConsoleInput :model-value="created" readonly aria-label="API key" class="min-w-0 flex-1 font-mono" @focus="($event.target as HTMLInputElement).select()" />
          <CopyButton :value="created" variant="outline" label="Copy" @error="copyKeyFailed" />
        </div>
        <form v-else id="vitehub-api-key-create" class="grid gap-4" @submit.prevent="create">
          <ConsoleField label="Name" required :error="createProblem">
            <template #error="{ error }">
              <span role="alert">{{ error }}</span>
            </template>
            <ConsoleInput v-model="name" required maxlength="100" placeholder="GitHub Actions" class="w-full" autofocus />
          </ConsoleField>
          <ConsoleField label="Projects" hint="Optional" help="Without projects, the key opens every project of the team.">
            <ConsoleSelect v-model="scope" :items="teamProjects" search multiple placeholder="All projects" class="w-full" />
          </ConsoleField>
          <ConsoleField label="Expires after">
            <ConsoleSelect v-model="days" :items="lifetimes" class="w-full" />
          </ConsoleField>
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <template v-if="created">
            <Button data-variant="solid" data-size="sm" @click="creating = false"><span data-slot="label">Done</span></Button>
          </template>
          <template v-else>
            <Button data-variant="outline" data-size="sm" :disabled="createBusy" @click="creating = false"><span data-slot="label">Cancel</span></Button>
            <Button form="vitehub-api-key-create" data-variant="solid" data-size="sm" type="submit" :disabled="createBusy" :aria-busy="createBusy || undefined"><Icon v-if="createBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Create key</span></Button>
          </template>
        </div>
      </template>
    </ConsoleDialog>

    <ConsoleDialog
      :open="revoking !== undefined"
      :title="`Revoke ${revoking?.name ?? 'this key'}?`"
      description="The CLI or CI job that uses it stops working at once."
      :dismissible="!revokeBusy"
      @update:open="(value: boolean) => { if (!value) revoking = undefined; }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button data-variant="outline" data-size="sm" :disabled="revokeBusy" @click="revoking = undefined"><span data-slot="label">Cancel</span></Button>
          <Button data-variant="solid" data-color="error" data-size="sm" :disabled="revokeBusy" :aria-busy="revokeBusy || undefined" @click="revoke"><Icon v-if="revokeBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Revoke key</span></Button>
        </div>
      </template>
    </ConsoleDialog>
  </ConsoleSettingsCard>
</template>
