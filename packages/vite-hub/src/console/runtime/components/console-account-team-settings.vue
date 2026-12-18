<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";

import { archiveConsoleTeam, leaveConsoleTeam, updateConsoleTeam } from "../client/account";
import { canManageConsoleProjects, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { useConsoleToast } from "../client/toast";
import ConsoleAppLogo from "./console-app-logo.vue";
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
const saveProblem = ref<string>();
const saving = ref(false);

function cleanTeamName(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const cleanName = computed(() => cleanTeamName(name.value));
const cleanLogo = computed(() => logo.value.trim());
const nameChanged = computed(() => cleanName.value !== cleanTeamName(savedName.value));
const logoChanged = computed(() => cleanLogo.value !== savedLogo.value);
const dirty = computed(() => nameChanged.value || logoChanged.value);
const logoAddress = computed(() => cleanLogo.value.startsWith("https://") && URL.canParse(cleanLogo.value) ? cleanLogo.value : undefined);

const previewAddress = ref(savedLogo.value || undefined);
const previewFailed = ref(false);
let previewTimer: ReturnType<typeof setTimeout> | undefined;

function teamLogo(teamName: string, address: string | undefined) {
  return { name: teamName, host: "", letter: teamName.trim().charAt(0).toUpperCase() || "T", ...(address ? { icons: [address] } : {}) };
}

const preview = computed(() => teamLogo(cleanName.value, previewAddress.value));
const saved = computed(() => teamLogo(savedName.value, savedLogo.value || undefined));

watch(savedName, (value, previous) => { if (!saving.value && name.value === previous) name.value = value; }, { flush: "sync" });
watch(savedLogo, (value, previous) => { if (!saving.value && logo.value === previous) logo.value = value; }, { flush: "sync" });
watch(name, () => { nameProblem.value = undefined; saveProblem.value = undefined; });
watch(logo, () => { logoProblem.value = undefined; saveProblem.value = undefined; });
watch(logoAddress, (value) => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    previewAddress.value = value;
    previewFailed.value = false;
  }, 400);
});
onBeforeUnmount(() => clearTimeout(previewTimer));

function logoIssue(): string | undefined {
  if (!cleanLogo.value) return undefined;
  if (cleanLogo.value.length > 2048) return "Use an address of 2048 characters or fewer.";
  return logoAddress.value ? undefined : "Use an address that starts with https://.";
}

function nameIssue(): string | undefined {
  if (!cleanName.value) return "Enter a team name.";
  return cleanName.value.length > 80 ? "Use 80 characters or fewer." : undefined;
}

function checkLogo(): void {
  logoProblem.value = logoIssue();
}

function discard(): void {
  name.value = savedName.value;
  logo.value = savedLogo.value;
}

function remember(teamId: string, change: { name?: string, logoUrl?: string | null }): void {
  const current = projects.account.value;
  if (!current) return;
  projects.account.value = {
    ...current,
    teams: current.teams.map((item) => {
      if (item.id !== teamId) return item;
      const { logo: previous, ...rest } = item;
      const next = change.logoUrl === undefined ? previous : change.logoUrl;
      return { ...rest, name: change.name ?? item.name, ...(next ? { logo: next } : {}) };
    }),
  };
}

async function save(): Promise<void> {
  const current = team.value;
  if (!current || saving.value || !dirty.value) return;
  nameProblem.value = nameIssue();
  logoProblem.value = logoIssue();
  saveProblem.value = undefined;
  if (nameProblem.value || logoProblem.value) {
    (nameProblem.value ? nameField : logoField).value?.inputRef?.focus();
    return;
  }
  const change = {
    ...(nameChanged.value ? { name: cleanName.value } : {}),
    ...(logoChanged.value ? { logoUrl: cleanLogo.value || null } : {}),
  };
  const submitted = { name: name.value, logo: logo.value };
  saving.value = true;
  try {
    await updateConsoleTeam(current.id, change);
    remember(current.id, change);
    if (name.value === submitted.name) name.value = savedName.value;
    if (logo.value === submitted.logo) logo.value = savedLogo.value;
    toast.show({ title: `Team ${[change.name === undefined ? "" : "name", change.logoUrl === undefined ? "" : "logo"].filter(Boolean).join(" and ")} saved` });
  }
  catch (error) {
    if (change.name === undefined && name.value === submitted.name) name.value = savedName.value;
    if (change.logoUrl === undefined && logo.value === submitted.logo) logo.value = savedLogo.value;
    await nextTick();
    saveProblem.value = error instanceof Error ? error.message : "The team was not saved. Try again.";
  }
  saving.value = false;
}

const archiving = ref(false);
const archiveBusy = ref(false);
const archiveProblem = ref<string>();

async function archiveTeam(): Promise<void> {
  const current = team.value;
  if (!current || archiveBusy.value) return;
  archiveBusy.value = true;
  archiveProblem.value = undefined;
  try {
    await archiveConsoleTeam(current.id, account.value?.teams.find(item => item.id !== current.id)?.id);
    reloadConsoleAccount();
  }
  catch (error) {
    archiveProblem.value = error instanceof Error ? error.message : `${current.name} was not moved to Trash. Try again.`;
    archiveBusy.value = false;
  }
}

function closeArchive(): void {
  archiving.value = false;
  archiveProblem.value = undefined;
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
          <ConsoleField label="Team name" class="max-w-105" :error="nameProblem">
            <ConsoleInput ref="nameField" v-model="name" autocomplete="off" spellcheck="false" size="md" class="w-full" input-class="pointer-coarse:min-h-11" />
          </ConsoleField>
          <ConsoleField label="Team logo" class="max-w-105" help="The https:// address of an image. The Console stores the address and uploads no file. Leave it empty to remove the logo." :error="logoProblem">
            <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
              <ConsoleAppLogo :app="preview" class="vitehub-team-logo" @failed="previewFailed = true" />
              <ConsoleInput ref="logoField" v-model="logo" type="url" autocomplete="off" spellcheck="false" placeholder="https://example.com/logo.png" size="md" class="w-full min-w-0 sm:flex-1" input-class="pointer-coarse:min-h-11" @blur="checkLogo" />
            </div>
            <p v-if="previewFailed" class="mt-1.5 text-xs text-muted">Couldn't load this image. Teammates will see the initial instead.</p>
          </ConsoleField>
        </form>
        <template #footer>
          <span role="status"><span v-if="saveProblem" class="text-error">{{ saveProblem }}</span><template v-else-if="dirty">You have unsaved changes.</template></span>
        </template>
        <template #action>
          <div class="flex gap-2">
            <Button v-if="dirty" class="pointer-coarse:min-h-11" form="vitehub-team-settings-general" data-variant="outline" data-size="sm" type="reset" :disabled="saving"><span data-slot="label">Discard</span></Button>
            <Button class="pointer-coarse:min-h-11" form="vitehub-team-settings-general" data-variant="solid" data-size="sm" type="submit" :disabled="!dirty || saving" :aria-busy="saving || undefined"><Icon v-if="saving" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Save</span></Button>
          </div>
        </template>
      </ConsoleSettingsCard>
      <ConsoleSettingsCard v-else title="General">
        <div class="flex items-center gap-3">
          <ConsoleAppLogo :app="saved" class="vitehub-team-logo" />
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
        title="Archive team"
        :description="`Move ${team?.name ?? 'this team'} to Trash. It keeps its members, invitations and API keys, and no member can open it. A team with linked apps or a personal team cannot go to Trash.`"
        danger
      >
        <template #footer>Only owners can archive a team. An owner or admin can restore it from Trash.</template>
        <template #action>
          <Button data-variant="outline" data-size="sm" @click="archiving = true"><Icon name="i-lucide-trash-2" data-slot="leadingIcon" /><span data-slot="label">Archive team</span></Button>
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
      :open="archiving"
      :title="`Move ${team?.name ?? 'the team'} to Trash?`"
      description="No member can open the team while it is in Trash. It keeps its members, invitations and API keys. An owner or admin can restore it from Trash."
      :dismissible="!archiveBusy"
      :close="{ disabled: archiveBusy }"
      @update:open="(value: boolean) => { if (!value) closeArchive(); }"
    >
      <template v-if="archiveProblem" #body>
        <p role="alert" class="text-sm text-error">{{ archiveProblem }}</p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button data-variant="outline" data-size="sm" :disabled="archiveBusy" @click="closeArchive"><span data-slot="label">Cancel</span></Button>
          <Button data-variant="solid" data-size="sm" :disabled="archiveBusy" :aria-busy="archiveBusy || undefined" @click="archiveTeam"><Icon v-if="archiveBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Move to Trash</span></Button>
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

<style>
.vitehub-app-logo.vitehub-team-logo {
  border-radius: 0.5rem;
  font-size: 1.125rem;
  height: 3rem;
  width: 3rem;
}
</style>
