<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onMounted, ref, shallowRef } from "vue";

import type { ConsolePasskey } from "../client/account";
import { addConsolePasskey, deleteConsolePasskey, earlyConsoleSignInState, linkConsoleGitHub, loadConsoleSignInState, renameConsoleAccount } from "../client/account";
import { useConsoleProjects } from "../client/project-session";
import { useConsoleToast } from "../client/toast";
import ConsoleAccountApiKeys from "./console-account-api-keys.vue";
import ConsoleSettingsCard from "./console-settings-card.vue";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";

/** The account settings of an `account` Console: the name, GitHub sign-in, passkeys, and API keys. */
const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);
const name = ref(account.value?.user.name ?? "");
const saving = ref(false);
const passkeys = shallowRef<ConsolePasskey[]>();
const providers = shallowRef<string[]>();
const githubAvailable = ref(false);
const busy = ref<string>();
const loadProblem = ref(false);
const removing = ref<ConsolePasskey>();
const removeBusy = ref(false);
const removeProblem = ref<string>();
// The supported check is synchronous, so the passkey button never flashes.
const passkeySupport = typeof window.PublicKeyCredential === "function";

const github = computed(() => providers.value?.includes("github") ?? false);
// The Console keeps one way to sign in. The last passkey of an account without GitHub has no Remove button.
const methodCount = computed(() => (passkeys.value?.length ?? 0) + (github.value ? 1 : 0));
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Loads the sign-in methods. A failed load keeps the rows that the page shows, and says so. */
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

// The link to this page starts the load when the pointer or the focus reaches it.
onMounted(() => load(earlyConsoleSignInState.take()));

async function run(id: string, action: () => Promise<void>, done?: string): Promise<void> {
  if (busy.value) return;
  busy.value = id;
  try {
    await action();
    if (done) toast.show({ title: done });
    await load();
  }
  catch (error) {
    // A person who closed the browser's passkey sheet changed nothing.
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
    // The removed row took its button along, so focus goes to the list heading once the dialog has closed.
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

async function save(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    await renameConsoleAccount(name.value);
    // The page loads again where it is, so the new name in the field and the sidebar confirms the change.
    window.location.reload();
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "Try again." });
    saving.value = false;
  }
}

function added(value: string | undefined): string {
  return value ? `Added ${dateFormat.format(new Date(value))}` : "Added before dates were kept";
}
</script>

<template>
  <div class="grid max-w-190 gap-5">
    <ConsoleSettingsCard title="Name" description="People in your teams see this name.">
      <form id="vitehub-settings-name" @submit.prevent="save">
        <UInput v-model="name" autocomplete="name" aria-label="Name" required class="w-full max-w-105" />
      </form>
      <template #footer>The same in every team.</template>
      <template #action>
        <Button form="vitehub-settings-name" data-variant="solid" data-size="sm" type="submit" :disabled="(!name.trim() || name.trim() === account?.user.name) || saving" :aria-busy="saving || undefined"><Icon v-if="saving" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Save</span></Button>
      </template>
    </ConsoleSettingsCard>

    <ConsoleSettingsCard title="Sign-in methods" description="Use any of them to sign in to the Console." heading-id="vitehub-settings-sign-in">
      <ul v-if="!passkeys || passkeys.length || githubAvailable || github" class="vitehub-account-list">
        <li v-if="githubAvailable || github" class="vitehub-account-list__row">
          <Icon name="i-lucide-github" class="vitehub-account-icon shrink-0 text-muted" aria-hidden="true" />
          <span class="grid min-w-0 flex-1">
            <span class="text-sm font-medium text-highlighted">GitHub</span>
            <span class="text-xs text-muted">{{ github ? "Connected" : "Sign in with GitHub, and accept invitations sent to its email." }}</span>
          </span>
          <Button v-if="providers && !github" data-variant="outline" data-size="sm" :disabled="busy === 'github'" :aria-busy="(busy === 'github') || undefined" @click="run('github', () => linkConsoleGitHub(`${projects.pageOrigin}/settings`))"><Icon v-if="busy === 'github'" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Connect</span></Button>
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
            <span class="text-xs text-muted">{{ added(passkey.createdAt) }}{{ methodCount === 1 ? " · Only sign-in method" : "" }}</span>
          </span>
          <ConsoleTooltip v-if="methodCount > 1" text="Remove passkey">
            <Button :aria-label="`Remove the passkey ${added(passkey.createdAt).toLowerCase()}`" data-variant="ghost" data-size="xs" data-square :disabled="busy === passkey.id" :aria-busy="(busy === passkey.id) || undefined" @click="removing = passkey"><Icon v-if="busy === passkey.id" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-trash-2" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </li>
      </ul>
      <UModal
        :open="removing !== undefined"
        title="Remove this passkey?"
        description="You can no longer sign in with it."
        :dismissible="!removeBusy"
        :close="{ disabled: removeBusy }"
        :ui="{ content: 'sm:max-w-[440px]' }"
        @update:open="(value: boolean) => { if (!value) closeRemove(); }"
      >
        <template v-if="removeProblem" #body>
          <p role="alert" class="text-[13px] text-error">{{ removeProblem }}</p>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <Button data-variant="ghost" data-size="sm" :disabled="removeBusy" @click="closeRemove"><span data-slot="label">Cancel</span></Button>
            <Button data-variant="solid" data-color="error" data-size="sm" :disabled="removeBusy" :aria-busy="removeBusy || undefined" @click="removePasskey"><Icon v-if="removeBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Remove passkey</span></Button>
          </div>
        </template>
      </UModal>
      <div v-if="loadProblem" role="alert" class="mt-3 flex items-center gap-2 text-[13px] text-error">
        The sign-in methods did not load.
        <Button data-variant="ghost" data-size="xs" @click="load()"><span data-slot="label">Retry</span></Button>
      </div>
      <template #footer>The Console keeps at least one way to sign in.</template>
      <template v-if="passkeySupport" #action>
        <Button data-variant="outline" data-size="sm" :disabled="busy === 'passkey'" :aria-busy="(busy === 'passkey') || undefined" @click="run('passkey', addConsolePasskey, 'Passkey added')"><Icon v-if="busy === 'passkey'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add a passkey</span></Button>
      </template>
    </ConsoleSettingsCard>

    <ConsoleAccountApiKeys />
  </div>
</template>
