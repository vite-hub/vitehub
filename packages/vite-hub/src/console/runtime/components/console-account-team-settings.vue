<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, useTemplateRef, watch } from "vue";

import { deleteConsoleTeam, leaveConsoleTeam, renameConsoleTeam, setConsoleTeamLogo } from "../client/account";
import { canManageConsoleProjects, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { useConsoleToast } from "../client/toast";
import ConsoleAvatar from "./console-avatar.vue";
import ConsoleField from "./console-field.vue";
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

const savedName = computed(() => team.value?.name ?? "");
const savedLogo = computed(() => team.value?.logo ?? "");
const name = ref(savedName.value);
const logo = ref(savedLogo.value);
const nameField = useTemplateRef("nameField");
const logoField = useTemplateRef("logoField");
const nameProblem = ref<string>();
const logoProblem = ref<string>();
const logoStatus = ref<string>();
const saving = ref(false);

const cleanName = computed(() => name.value.replace(/\s+/g, " ").trim());
const cleanLogo = computed(() => logo.value.trim());
const logoAddress = computed(() => cleanLogo.value.startsWith("https://") && URL.canParse(cleanLogo.value) ? cleanLogo.value : undefined);
const logoFailed = computed(() => logoAddress.value !== undefined && logoStatus.value === "error");
const nameChanged = computed(() => cleanName.value !== savedName.value);
const logoChanged = computed(() => cleanLogo.value !== savedLogo.value);
const dirty = computed(() => nameChanged.value || logoChanged.value);
const initials = computed(() => cleanName.value.split(" ").filter(Boolean).slice(0, 2).map(word => word.charAt(0)).join("").toUpperCase());

watch(savedName, (value, previous) => { if (name.value === previous) name.value = value; });
watch(savedLogo, (value, previous) => { if (logo.value === previous) logo.value = value; });
watch(cleanName, (value) => { if (value) nameProblem.value = undefined; });
watch(logoAddress, (value) => { if (value || !cleanLogo.value) logoProblem.value = undefined; });

function checkLogo(): void {
  if (cleanLogo.value && !logoAddress.value) logoProblem.value = "Use an address that starts with https://.";
}

function discard(): void {
  name.value = savedName.value;
  logo.value = savedLogo.value;
  nameProblem.value = undefined;
  logoProblem.value = undefined;
}

function remember(change: { name?: string, logo?: string }): void {
  const current = projects.account.value;
  if (!current) return;
  projects.account.value = {
    ...current,
    teams: current.teams.map((item) => {
      if (item.id !== current.teamId) return item;
      const { logo: previous, ...rest } = item;
      const next = change.logo ?? previous;
      return { ...rest, name: change.name ?? item.name, ...(next ? { logo: next } : {}) };
    }),
  };
}

async function save(): Promise<void> {
  if (saving.value || !dirty.value) return;
  if (!cleanName.value) {
    nameProblem.value = "Enter a team name.";
    nameField.value?.inputRef?.focus();
    return;
  }
  if (cleanLogo.value && !logoAddress.value) {
    checkLogo();
    logoField.value?.inputRef?.focus();
    return;
  }
  saving.value = true;
  const changed: string[] = [];
  let field = nameProblem;
  try {
    if (nameChanged.value) {
      await renameConsoleTeam(cleanName.value);
      remember({ name: cleanName.value });
      changed.push("name");
    }
    field = logoProblem;
    if (logoChanged.value) {
      await setConsoleTeamLogo(cleanLogo.value);
      remember({ logo: cleanLogo.value });
      changed.push("logo");
    }
  }
  catch (error) {
    field.value = error instanceof Error ? error.message : "Try again.";
  }
  if (changed.length) toast.show({ title: `Team ${changed.join(" and ")} saved` });
  saving.value = false;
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
      <ConsoleSettingsCard v-if="manage" title="General">
        <form id="vitehub-team-settings-general" class="grid gap-5" novalidate @submit.prevent="save" @reset.prevent="discard">
          <ConsoleField label="Team name" :error="nameProblem">
            <ConsoleInput ref="nameField" v-model="name" autocomplete="off" spellcheck="false" size="md" class="w-full max-w-105" input-class="pointer-coarse:min-h-11" />
          </ConsoleField>
          <ConsoleField label="Team logo" help="The https:// address of an image. The Console stores the address and uploads no file. Leave it empty to remove the logo." :error="logoProblem">
            <div class="flex items-center gap-3">
              <ConsoleAvatar :src="logoAddress" :text="initials || 'T'" size="xl" aria-hidden="true" @status="logoStatus = $event" />
              <ConsoleInput ref="logoField" v-model="logo" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://example.com/logo.png" size="md" class="min-w-0 flex-1 max-w-105" input-class="pointer-coarse:min-h-11" @blur="checkLogo" />
            </div>
            <p v-if="logoFailed" role="alert" class="mt-1.5 text-xs text-error">The image did not load. Check the address.</p>
          </ConsoleField>
        </form>
        <template #footer>{{ dirty ? "You have unsaved changes." : "Only owners and admins can change these." }}</template>
        <template #action>
          <div class="flex gap-2">
            <Button class="pointer-coarse:min-h-11" form="vitehub-team-settings-general" data-variant="outline" data-size="sm" type="reset" :disabled="!dirty || saving"><span data-slot="label">Discard</span></Button>
            <Button class="pointer-coarse:min-h-11" form="vitehub-team-settings-general" data-variant="solid" data-size="sm" type="submit" :disabled="!dirty || saving" :aria-busy="saving || undefined"><Icon v-if="saving" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Save</span></Button>
          </div>
        </template>
      </ConsoleSettingsCard>
      <ConsoleSettingsCard v-else title="General">
        <div class="flex items-center gap-3">
          <ConsoleAvatar :src="savedLogo || undefined" :text="initials || 'T'" size="xl" aria-hidden="true" />
          <ConsoleSettingsValue label="Team name" :value="team?.name" />
        </div>
        <template #footer>Only owners and admins can change these.</template>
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
