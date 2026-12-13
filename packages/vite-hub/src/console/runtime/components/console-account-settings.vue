<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";

import type { ConsolePasskey } from "../client/account";
import { addConsolePasskey, deleteConsolePasskey, earlyConsoleSignInState, linkConsoleGitHub, loadConsoleSignInState, renameConsoleAccount } from "../client/account";
import { useConsoleProjects } from "../client/project-session";
import { useConsoleToast } from "../client/toast";
import ConsoleAccountApiKeys from "./console-account-api-keys.vue";
import ConsoleAccountAgents from "./console-account-agents.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSettings from "./console-settings.vue";
import ConsoleSettingsCard from "./console-settings-card.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleField from "./console-field.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);
const savedName = computed(() => account.value?.user.name ?? "");
const name = ref(savedName.value);
const normalized = (value: string) => value.replace(/\s+/g, " ").trim();
const dirty = computed(() => normalized(name.value) !== normalized(savedName.value));
const saving = ref(false);
const nameProblem = ref<string>();
const passkeys = shallowRef<ConsolePasskey[]>();
const providers = shallowRef<string[]>();
const githubAvailable = ref(false);
const busy = ref<string>();
const loadProblem = ref(false);
const removing = ref<ConsolePasskey>();
const removeBusy = ref(false);
const removeProblem = ref<string>();
const passkeySupport = typeof window.PublicKeyCredential === "function";

const github = computed(() => providers.value?.includes("github") ?? false);
const methodCount = computed(() => (passkeys.value?.length ?? 0) + (github.value ? 1 : 0));
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

watch(savedName, (fresh, previous) => {
  if (!saving.value && normalized(name.value) === normalized(previous)) name.value = fresh;
}, { flush: "sync" });

async function load(answer = loadConsoleSignInState()): Promise<void> {
  try {
    const state = await answer;
    passkeys.value = state.passkeys;
    providers.value = state.providers;
    githubAvailable.value = state.methods.github;
    loadProblem.value = false;
  }
  catch {
    loadProblem.value = true;
  }
}

onMounted(() => load(earlyConsoleSignInState.take()));

const sections = [
  { id: "profile", label: "Profile", href: window.location.pathname },
  { id: "connect-ai", label: "AI tools", href: "#connect-ai" },
  { id: "api-keys", label: "API keys", href: "#vitehub-settings-api-keys" },
];

function currentSection(): string {
  return sections.find(item => item.href === window.location.hash)?.id ?? "profile";
}

const section = ref(currentSection());
watch(projects.gate, () => { section.value = currentSection(); });

function select(id: string): void {
  section.value = id;
  window.history.replaceState(window.history.state, "", sections.find(item => item.id === id)?.href);
}

async function run(id: string, action: () => Promise<void>, done?: string): Promise<void> {
  if (busy.value) return;
  busy.value = id;
  try {
    await action();
    if (done) toast.show({ title: done });
    await load();
  }
  catch (error) {
    if (!(error instanceof DOMException && error.name === "NotAllowedError")) toast.show({ title: error instanceof Error ? error.message : "Try again." });
  }
  busy.value = undefined;
}

async function removePasskey(): Promise<void> {
  const passkey = removing.value;
  if (!passkey || removeBusy.value) return;
  removeBusy.value = true;
  removeProblem.value = undefined;
  try {
    await deleteConsolePasskey(passkey.id);
    toast.show({ title: "Passkey removed" });
    removeBusy.value = false;
    removing.value = undefined;
    await load();
    void nextTick(() => setTimeout(() => document.getElementById("vitehub-settings-sign-in")?.focus(), 300));
  }
  catch (error) {
    removeProblem.value = error instanceof Error ? error.message : "The passkey was not removed. Try again.";
    removeBusy.value = false;
  }
}

function closeRemove(): void {
  removing.value = undefined;
  removeProblem.value = undefined;
}

function discard(): void {
  name.value = savedName.value;
  nameProblem.value = undefined;
}

async function save(): Promise<void> {
  if (saving.value || !dirty.value) return;
  const submittedName = name.value;
  saving.value = true;
  nameProblem.value = undefined;
  try {
    const saved = await renameConsoleAccount(submittedName);
    const current = projects.account.value;
    if (current) projects.account.value = { ...current, user: { ...current.user, name: saved } };
    if (name.value === submittedName) name.value = saved;
    toast.show({ title: "Name saved" });
  }
  catch (error) {
    nameProblem.value = error instanceof Error ? error.message : "The name was not saved. Try again.";
  }
  saving.value = false;
}

function added(value: string | undefined): string {
  return value ? `Added ${dateFormat.format(new Date(value))}` : "Added before dates were kept";
}
</script>

<template>
  <ConsoleSettings label="Account settings" :sections :current="section" @select="select">
    <ConsoleSettingsCard v-if="section === 'profile'" title="Name">
      <form id="vitehub-settings-name" novalidate @submit.prevent="save" @reset.prevent="discard">
        <ConsoleField :error="nameProblem">
          <ConsoleInput v-model="name" autocomplete="name" aria-label="Name" maxlength="100" size="md" class="w-full max-w-105" input-class="pointer-coarse:min-h-11" @input="nameProblem = undefined" />
        </ConsoleField>
      </form>
      <template #footer>
        <span role="status">{{ dirty ? "You have unsaved changes." : "" }}</span>
      </template>
      <template #action>
        <div class="flex gap-2">
          <Button v-if="dirty" class="pointer-coarse:min-h-11" form="vitehub-settings-name" data-variant="outline" data-size="sm" type="reset" :disabled="saving"><span data-slot="label">Discard</span></Button>
          <Button class="pointer-coarse:min-h-11" form="vitehub-settings-name" data-variant="solid" data-size="sm" type="submit" :disabled="!dirty || saving" :aria-busy="saving || undefined"><Icon v-if="saving" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Save</span></Button>
        </div>
      </template>
    </ConsoleSettingsCard>

    <ConsoleSettingsCard v-if="section === 'profile'" title="Sign-in methods" heading-id="vitehub-settings-sign-in">
      <ul v-if="!passkeys || passkeys.length || githubAvailable || github" class="vitehub-account-list">
        <li v-if="githubAvailable || github" class="vitehub-account-list__row">
          <Icon name="i-lucide-github" class="vitehub-account-icon shrink-0 text-muted" aria-hidden="true" />
          <span class="grid min-w-0 flex-1">
            <span class="text-sm font-medium text-highlighted">GitHub</span>
            <span class="text-xs text-muted">{{ github ? "Connected" : "Sign in with GitHub, and accept invitations sent to its email." }}</span>
          </span>
          <Button v-if="providers && !github" class="pointer-coarse:min-h-11" data-variant="outline" data-size="sm" :disabled="busy === 'github'" :aria-busy="(busy === 'github') || undefined" @click="run('github', () => linkConsoleGitHub(`${projects.pageOrigin}/settings`))"><Icon v-if="busy === 'github'" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Connect</span></Button>
        </li>
        <!-- Two rows, GitHub and a passkey, the list of most accounts. -->
        <template v-if="!passkeys && !loadProblem">
          <li v-for="index in 2" :key="index" class="vitehub-account-list__row" aria-hidden="true">
            <div data-slot="skeleton" aria-hidden="true" class="vitehub-account-icon shrink-0" />
            <span class="grid flex-1 gap-1.5 py-0.5">
              <div data-slot="skeleton" aria-hidden="true" class="h-3.5 w-24" />
              <div data-slot="skeleton" aria-hidden="true" class="h-3 w-40" />
            </span>
          </li>
        </template>
        <li v-for="passkey in passkeys ?? []" :key="passkey.id" class="vitehub-account-list__row">
          <Icon name="i-lucide-key-round" class="vitehub-account-icon shrink-0 text-muted" aria-hidden="true" />
          <span class="grid min-w-0 flex-1">
            <span class="truncate text-sm font-medium text-highlighted">Passkey</span>
            <span class="text-xs text-muted"><ConsoleRelativeTime v-if="passkey.createdAt" prefix="Added" :value="passkey.createdAt" /><template v-else>Added before dates were kept</template></span>
          </span>
          <ConsoleTooltip v-if="methodCount > 1" text="Remove passkey">
            <Button class="vitehub-account-row-action" :aria-label="`Remove the passkey ${added(passkey.createdAt).toLowerCase()}`" data-variant="ghost" data-size="xs" data-square :disabled="busy === passkey.id" :aria-busy="(busy === passkey.id) || undefined" @click="removing = passkey"><Icon v-if="busy === passkey.id" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-trash-2" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </li>
      </ul>
      <ConsoleDialog
        :open="removing !== undefined"
        title="Remove this passkey?"
        description="You can no longer sign in with it."
        :dismissible="!removeBusy"
        :close="{ disabled: removeBusy }"
        @update:open="(value: boolean) => { if (!value) closeRemove(); }"
      >
        <template v-if="removeProblem" #body>
          <p role="alert" class="text-sm text-error">{{ removeProblem }}</p>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <Button data-variant="outline" data-size="sm" :disabled="removeBusy" @click="closeRemove"><span data-slot="label">Cancel</span></Button>
            <Button data-variant="solid" data-color="error" data-size="sm" :disabled="removeBusy" :aria-busy="removeBusy || undefined" @click="removePasskey"><Icon v-if="removeBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Remove passkey</span></Button>
          </div>
        </template>
      </ConsoleDialog>
      <div v-if="loadProblem" role="alert" class="mt-3 flex items-center gap-2 text-sm text-error">
        The sign-in methods did not load.
        <Button data-variant="ghost" data-size="xs" @click="load()"><span data-slot="label">Retry</span></Button>
      </div>
      <template #footer>The Console keeps at least one way to sign in.</template>
      <template v-if="passkeySupport" #action>
        <Button class="pointer-coarse:min-h-11" data-variant="outline" data-size="sm" :disabled="busy === 'passkey'" :aria-busy="(busy === 'passkey') || undefined" @click="run('passkey', addConsolePasskey, 'Passkey added')"><Icon v-if="busy === 'passkey'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add passkey</span></Button>
      </template>
    </ConsoleSettingsCard>

    <ConsoleAccountAgents v-else-if="section === 'connect-ai'" />
    <ConsoleAccountApiKeys v-else />
  </ConsoleSettings>
</template>
