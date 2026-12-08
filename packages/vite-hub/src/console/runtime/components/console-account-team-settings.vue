<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, onMounted, ref } from "vue";

import { deleteConsoleTeam, leaveConsoleTeam, listConsoleTeams, renameConsoleTeam, setConsoleTeamLogo } from "../client/account";
import { canManageConsoleProjects, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { ConsoleRequestError } from "../client/request";
import { useConsoleToast } from "../client/toast";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSettings from "./console-settings.vue";
import ConsoleSettingsCard from "./console-settings-card.vue";
import ConsoleSettingsValue from "./console-settings-value.vue";
import ConsoleDialog from "./console-dialog.vue";

const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);
const team = computed(() => account.value?.teams.find(item => item.id === account.value?.teamId));
const manage = computed(() => account.value ? canManageConsoleProjects(account.value) : false);
const isOwner = computed(() => account.value?.roles.includes("owner") ?? false);
const canLeave = computed(() => Boolean(team.value) && !isOwner.value);

const sections = computed(() => [
  { id: "general", label: "General" },
  ...(canLeave.value || isOwner.value ? [{ id: "danger", label: "Danger zone" }] : []),
].map(item => ({ ...item, href: `${window.location.pathname}${item.id === "general" ? "" : `#${item.id}`}` })));
const requested = ref(window.location.hash.slice(1));
const section = computed(() => sections.value.some(item => item.id === requested.value) ? requested.value : "general");

function select(id: string): void {
  requested.value = id;
  window.history.replaceState(window.history.state, "", sections.value.find(item => item.id === id)?.href);
}

const name = ref(team.value?.name ?? "");
const renaming = ref(false);

async function rename(): Promise<void> {
  if (renaming.value || name.value.trim() === team.value?.name) return;
  renaming.value = true;
  try {
    await renameConsoleTeam(name.value);
    window.location.reload();
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "Try again." });
    renaming.value = false;
  }
}

const logo = ref("");
const savedLogo = ref<string>();
const logoLoadProblem = ref<string>();
const savingLogo = ref(false);

onMounted(() => {
  void listConsoleTeams().then((teams) => {
    const current = teams.find(item => item.id === team.value?.id);
    if (!current) {
      logoLoadProblem.value = "The team logo did not load. Reload the page to try again.";
      return;
    }
    logo.value = savedLogo.value = current.logo ?? "";
  }).catch((error: unknown) => {
    logoLoadProblem.value = error instanceof ConsoleRequestError ? error.message : "The team logo did not load.";
  });
});

async function saveLogo(): Promise<void> {
  const submitted = logo.value.trim();
  if (savingLogo.value || savedLogo.value === undefined || submitted === savedLogo.value) return;
  savingLogo.value = true;
  try {
    await setConsoleTeamLogo(submitted);
    savedLogo.value = submitted;
    toast.show({ title: savedLogo.value ? "Team logo saved" : "Team logo removed" });
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "Try again." });
  }
  savingLogo.value = false;
}

const deleting = ref(false);
const deleteBusy = ref(false);
const deleteProblem = ref<string>();

async function deleteTeam(): Promise<void> {
  const current = team.value;
  if (!current || deleteBusy.value) return;
  deleteBusy.value = true;
  deleteProblem.value = undefined;
  try {
    await deleteConsoleTeam(current.id, account.value?.teams.find(item => item.id !== current.id)?.id);
    reloadConsoleAccount();
  }
  catch (error) {
    deleteProblem.value = error instanceof Error ? error.message : `${current.name} was not deleted. Try again.`;
    deleteBusy.value = false;
  }
}

function closeDelete(): void {
  deleting.value = false;
  deleteProblem.value = undefined;
}

const leaving = ref(false);
const leaveBusy = ref(false);
const leaveProblem = ref<string>();

async function leave(): Promise<void> {
  const current = team.value;
  if (!current || leaveBusy.value) return;
  leaveBusy.value = true;
  leaveProblem.value = undefined;
  try {
    await leaveConsoleTeam(current.id, account.value?.teams.find(item => item.id !== current.id)?.id);
    reloadConsoleAccount();
  }
  catch (error) {
    leaveProblem.value = error instanceof Error ? error.message : `You did not leave ${current.name}. Try again.`;
    leaveBusy.value = false;
  }
}

function closeLeave(): void {
  leaving.value = false;
  leaveProblem.value = undefined;
}
</script>

<template>
  <ConsoleSettings label="Team settings" :sections="sections" :current="section" @select="select">
    <template v-if="section === 'general'">
      <ConsoleSettingsCard v-if="manage" title="Team name">
        <form id="vitehub-team-settings-name" @submit.prevent="rename">
          <ConsoleInput v-model="name" aria-label="Team name" required size="md" class="w-full max-w-105" />
        </form>
        <template #action>
          <Button form="vitehub-team-settings-name" data-variant="solid" data-size="sm" type="submit" :disabled="(!name.trim() || name.trim() === team?.name) || renaming" :aria-busy="renaming || undefined"><Icon v-if="renaming" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Save</span></Button>
        </template>
      </ConsoleSettingsCard>
      <ConsoleSettingsCard v-else title="Team name">
        <ConsoleSettingsValue label="Team name" :value="team?.name" />
        <template #footer>Only owners and admins can change it.</template>
      </ConsoleSettingsCard>

      <ConsoleSettingsCard v-if="manage" title="Team logo" description="The https:// address of an image. The Console stores the address and uploads no file. Leave it empty to remove the logo.">
        <form id="vitehub-team-settings-logo" @submit.prevent="saveLogo">
          <ConsoleInput v-model="logo" type="url" pattern="https://.*" aria-label="Team logo address" placeholder="https://example.com/logo.png" size="md" class="w-full max-w-105" :disabled="savedLogo === undefined || savingLogo" />
          <p v-if="logoLoadProblem" role="alert" class="mt-2 text-sm text-error">{{ logoLoadProblem }}</p>
        </form>
        <template #action>
          <Button form="vitehub-team-settings-logo" data-variant="solid" data-size="sm" type="submit" :disabled="savedLogo === undefined || logo.trim() === savedLogo || savingLogo" :aria-busy="savingLogo || undefined"><Icon v-if="savingLogo" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Save</span></Button>
        </template>
      </ConsoleSettingsCard>

      <ConsoleSettingsCard title="Team ID">
        <ConsoleSettingsValue label="Team ID" :value="team?.id" mono copy wrap />
      </ConsoleSettingsCard>
    </template>

    <template v-else-if="section === 'danger'">
      <ConsoleSettingsCard
        v-if="isOwner"
        title="Delete team"
        :description="`Delete ${team?.name ?? 'this team'} for good. Its members, invitations and API keys go with it. A team with linked apps or a personal team cannot be deleted.`"
        danger
      >
        <template #footer>Only owners can delete a team. This cannot be undone.</template>
        <template #action>
          <Button data-variant="outline" data-size="sm" @click="deleting = true"><Icon name="i-lucide-trash-2" data-slot="leadingIcon" /><span data-slot="label">Delete team</span></Button>
        </template>
      </ConsoleSettingsCard>
      <ConsoleSettingsCard
        v-else
        title="Leave team"
        :description="`You can no longer open the apps of ${team?.name ?? 'this team'}. An owner or admin can invite you again.`"
        danger
      >
        <template #footer>The apps of the team keep running.</template>
        <template #action>
          <Button data-variant="outline" data-size="sm" @click="leaving = true"><Icon name="i-lucide-log-out" data-slot="leadingIcon" /><span data-slot="label">Leave team</span></Button>
        </template>
      </ConsoleSettingsCard>
    </template>

    <ConsoleDialog
      :open="deleting"
      :title="`Delete ${team?.name ?? 'the team'}?`"
      description="Its members, invitations and API keys are removed. This cannot be undone."
      :dismissible="!deleteBusy"
      :close="{ disabled: deleteBusy }"
      @update:open="(value: boolean) => { if (!value) closeDelete(); }"
    >
      <template v-if="deleteProblem" #body>
        <p role="alert" class="text-sm text-error">{{ deleteProblem }}</p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button data-variant="outline" data-size="sm" :disabled="deleteBusy" @click="closeDelete"><span data-slot="label">Cancel</span></Button>
          <Button data-variant="solid" data-color="error" data-size="sm" :disabled="deleteBusy" :aria-busy="deleteBusy || undefined" @click="deleteTeam"><Icon v-if="deleteBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Delete team</span></Button>
        </div>
      </template>
    </ConsoleDialog>

    <ConsoleDialog
      :open="leaving"
      :title="`Leave ${team?.name ?? 'the team'}?`"
      description="You can no longer open its apps. An owner or admin can invite you again."
      :dismissible="!leaveBusy"
      :close="{ disabled: leaveBusy }"
      @update:open="(value: boolean) => { if (!value) closeLeave(); }"
    >
      <template v-if="leaveProblem" #body>
        <p role="alert" class="text-sm text-error">{{ leaveProblem }}</p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button data-variant="outline" data-size="sm" :disabled="leaveBusy" @click="closeLeave"><span data-slot="label">Cancel</span></Button>
          <Button data-variant="solid" data-color="error" data-size="sm" :disabled="leaveBusy" :aria-busy="leaveBusy || undefined" @click="leave"><Icon v-if="leaveBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Leave team</span></Button>
        </div>
      </template>
    </ConsoleDialog>
  </ConsoleSettings>
</template>
