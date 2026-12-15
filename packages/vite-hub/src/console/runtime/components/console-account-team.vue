<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onMounted, ref, shallowRef, watch, watchPostEffect } from "vue";

import type { ConsoleSignInMethods, ConsoleTeamDetails, ConsoleTeamInvitation, ConsoleTeamMember } from "../client/account";
import { accountAppStatusLabels, cancelConsoleInvitation, checkConsoleAccountProject, earlyConsoleTeam, inviteConsoleMember, loadConsoleSignInMethods, loadConsoleTeam, removeConsoleMember, resendConsoleInvitation, updateConsoleMemberAccess, updateConsoleMemberRole } from "../client/account";
import type { ConsoleAccessApp, ConsoleMemberAccess } from "../client/member-access";
import { accessApps, accessProblem, accessSummary, everyApp, sameAccess } from "../client/member-access";
import { canManageConsoleProjects, consoleInviteRequested, consoleProjectDisplayName, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { ConsoleRequestError } from "../client/request";
import { useConsoleToast } from "../client/toast";
import ConsoleMemberAccessEditor from "./console-member-access.vue";
import ConsoleSettings from "./console-settings.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleAvatar from "./console-avatar.vue";

const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);
const team = computed(() => account.value?.teams.find(item => item.id === account.value?.teamId));
const manage = computed(() => account.value ? canManageConsoleProjects(account.value) : false);
const isOwner = computed(() => account.value?.roles.includes("owner") ?? false);
const details = shallowRef<ConsoleTeamDetails>();
const loadProblem = ref<string>();
const methods = shallowRef<ConsoleSignInMethods>();

const email = ref("");
const role = ref<"member" | "admin">("member");
const roles = [
  { label: "Member", value: "member", description: "Opens the apps of the team." },
  { label: "Admin", value: "admin", description: "Also links apps and invites people." },
];
const inviting = ref(false);
const inviteProblem = ref<string>();
const removing = ref<ConsoleTeamMember>();
const removeBusy = ref(false);
const removeProblem = ref<string>();

const apps = computed<ConsoleAccessApp[]>(() => (account.value?.projects ?? []).map(project => ({ id: project.id, name: consoleProjectDisplayName(project), hosted: project.keyVariable === null })));
const sectionAnswers = new Map<string, Promise<string[]>>();
const inviteAccess = shallowRef<ConsoleMemberAccess>();
const editing = shallowRef<{ member?: ConsoleTeamMember }>();
const draft = shallowRef<ConsoleMemberAccess>(everyApp());
const accessBusy = ref(false);
const accessError = ref<string>();
const draftProblem = computed(() => accessProblem(draft.value, accessApps(apps.value, draft.value)));
const draftUnchanged = computed(() => editing.value?.member ? sameAccess(draft.value, editing.value.member.access) : false);
const roleChange = shallowRef<{ member: ConsoleTeamMember, role: "owner" | "admin" }>();
const roleBusy = ref(false);
const pendingInvite = computed(() => {
  const address = email.value.trim().toLowerCase();
  return address ? details.value?.invitations.find(item => item.email.toLowerCase() === address && !isExpired(item.expiresAt)) : undefined;
});

function summary(access: ConsoleMemberAccess): string {
  return accessSummary(access, apps.value);
}

function loadSections(projectId: string): Promise<string[]> {
  const key = `${account.value?.teamId ?? ""}:${projectId}`;
  let answer = sectionAnswers.get(key);
  if (!answer) {
    answer = checkConsoleAccountProject(projectId).then((check) => {
      if (check.status !== "connected") throw new ConsoleRequestError(check.code, `The app did not list its sections: ${accountAppStatusLabels[check.status]}.`);
      const sections = check.sections ?? [];
      return check.consoleEnvValues && !sections.includes("env") ? [...sections, "env"] : sections;
    });
    answer.catch(() => sectionAnswers.delete(key));
    sectionAnswers.set(key, answer);
  }
  return answer;
}

function editAccess(member?: ConsoleTeamMember): void {
  draft.value = member ? member.access : inviteAccess.value ?? pendingInvite.value?.access ?? { projectIds: [], projectSections: {} };
  accessError.value = undefined;
  editing.value = member ? { member } : {};
}

function closeAccess(): void {
  if (accessBusy.value) return;
  editing.value = undefined;
  accessError.value = undefined;
}

async function saveAccess(): Promise<void> {
  const member = editing.value?.member;
  if (draftProblem.value || accessBusy.value) return;
  if (!member) {
    inviteAccess.value = draft.value;
    editing.value = undefined;
    return;
  }
  accessBusy.value = true;
  accessError.value = undefined;
  try {
    const stored = await updateConsoleMemberAccess(member.id, draft.value);
    toast.show({ title: `${member.user.name} now reaches ${summary(stored)}` });
    accessBusy.value = false;
    editing.value = undefined;
    await load();
  }
  catch (error) {
    accessError.value = error instanceof Error ? error.message : "The access was not saved. Try again.";
    accessBusy.value = false;
  }
}

const roleItems = computed(() => [
  { label: "Member", value: "member" },
  { label: "Admin", value: "admin" },
  ...(isOwner.value ? [{ label: "Owner", value: "owner" }] : []),
]);

function canChangeRole(member: ConsoleTeamMember): boolean {
  return manage.value && (isOwner.value || member.role !== "owner");
}

async function changeRole(member: ConsoleTeamMember, value: string | number | (string | number)[] | null | undefined): Promise<void> {
  if (value !== "owner" && value !== "admin" && value !== "member") return;
  if (value === member.role) return;
  if (value !== "member" && member.role === "member" && member.access.projectIds) {
    roleChange.value = { member, role: value };
    return;
  }
  await applyRole(member, value);
}

async function confirmRole(): Promise<void> {
  const change = roleChange.value;
  if (!change || roleBusy.value) return;
  roleBusy.value = true;
  await applyRole(change.member, change.role);
  roleBusy.value = false;
  roleChange.value = undefined;
}

async function applyRole(member: ConsoleTeamMember, value: "owner" | "admin" | "member"): Promise<void> {
  const changingSelf = member.user.id === account.value?.user.id;
  try {
    await updateConsoleMemberRole(member.id, value);
    toast.show({ title: `${member.user.name} now has the ${value} role` });
    if (changingSelf) {
      reloadConsoleAccount();
      return;
    }
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "Try again." });
  }
  await load();
}

async function renew(id: string, invitee: string): Promise<void> {
  try {
    const { link } = await resendConsoleInvitation(id);
    const copied = await navigator.clipboard.writeText(link).then(() => true, () => false);
    toast.show({ title: copied ? `Invite renewed and link copied. Send it to ${invitee}.` : "Invite renewed. Copy its link from the list.", duration: 8_000 });
    await load();
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "Try again." });
  }
}

function focusHeading(id: string): void {
  void nextTick(() => setTimeout(() => document.getElementById(id)?.focus(), 300));
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

async function load(answer = loadConsoleTeam()): Promise<void> {
  const teamId = account.value?.teamId;
  try {
    const result = await answer;
    if (teamId !== account.value?.teamId) return;
    details.value = result;
    loadProblem.value = undefined;
  }
  catch (error) {
    if (teamId !== account.value?.teamId) return;
    loadProblem.value = error instanceof Error ? error.message : "The team did not load.";
  }
}

onMounted(() => {
  void load(earlyConsoleTeam.take());
  void loadConsoleSignInMethods().then((value) => { methods.value = value; });
});

watch(() => account.value?.teamId, (next, previous) => {
  if (previous === undefined || next === previous) return;
  details.value = undefined;
  loadProblem.value = undefined;
  sectionAnswers.clear();
  email.value = "";
  role.value = "member";
  inviteAccess.value = undefined;
  editing.value = undefined;
  roleChange.value = undefined;
  removing.value = undefined;
  accessBusy.value = false;
  void load();
});

watchPostEffect(() => {
  if (!consoleInviteRequested.value) return;
  const field = document.getElementById("vitehub-team-invite-email");
  if (!field) return;
  consoleInviteRequested.value = false;
  field.focus();
});

function initials(text: string): string {
  return text.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase();
}

function visibleEmail(value: string): string | undefined {
  return value.endsWith("@passkey.invalid") ? undefined : value;
}

function isExpired(value: string): boolean {
  return new Date(value).getTime() <= Date.now();
}

function expires(value: string): string {
  if (isExpired(value)) return "Expired";
  const hours = Math.round((new Date(value).getTime() - Date.now()) / 3_600_000);
  return `Expires ${hours < 24 ? relative.format(hours, "hour") : relative.format(Math.round(hours / 24), "day")}`;
}

watch([email, role], () => { inviteProblem.value = undefined; });
watch(() => email.value.trim().toLowerCase(), (address, previous) => {
  if (previous && address !== previous) inviteAccess.value = undefined;
});

async function invite(): Promise<void> {
  if (inviting.value) return;
  const invitee = email.value.trim();
  const field = document.getElementById("vitehub-team-invite-email");
  if (!invitee || (field instanceof HTMLInputElement && field.validity.typeMismatch)) {
    inviteProblem.value = invitee ? "Enter a valid email address." : "Enter an email address.";
    field?.focus();
    return;
  }
  if (pendingInvite.value && pendingInvite.value.role !== role.value) {
    inviteProblem.value = `The pending invite is for the ${pendingInvite.value.role} role. Cancel it before inviting this person with a different role.`;
    return;
  }
  if (role.value === "member" && !pendingInvite.value && !inviteAccess.value) {
    editAccess();
    return;
  }
  inviting.value = true;
  inviteProblem.value = undefined;
  try {
    const answer = pendingInvite.value && !inviteAccess.value
      ? await resendConsoleInvitation(pendingInvite.value.id)
      : await inviteConsoleMember(invitee, role.value, inviteAccess.value);
    const copied = await navigator.clipboard.writeText(answer.link).then(() => true, () => false);
    const reach = role.value === "member" ? ` It gives ${summary(answer.access)}.` : "";
    const title = answer.created
      ? copied ? `Invite link copied. Send it to ${invitee}.` : "Invite created. Copy its link below."
      : copied ? `Invite renewed and link copied. Send it to ${invitee}.` : "Invite renewed. Copy its link below.";
    toast.show({ title: `${title}${reach}`, duration: 8_000 });
    if (email.value.trim() === invitee) {
      email.value = "";
      inviteAccess.value = undefined;
    }
    await load();
  }
  catch (error) {
    const message = error instanceof Error ? error.message : "Try again.";
    if (email.value.trim() === invitee) inviteProblem.value = message;
    else toast.show({ title: `${invitee} was not invited. ${message}` });
  }
  inviting.value = false;
}

async function cancel(id: string): Promise<void> {
  try {
    await cancelConsoleInvitation(id);
    toast.show({ title: "Invite canceled" });
    await load();
    focusHeading(details.value?.invitations.length ? "vitehub-team-invitations" : "vitehub-team-members");
  }
  catch (error) {
    toast.show({ title: error instanceof Error ? error.message : "Try again." });
  }
}

async function remove(): Promise<void> {
  const member = removing.value;
  if (!member || removeBusy.value) return;
  removeBusy.value = true;
  removeProblem.value = undefined;
  try {
    await removeConsoleMember(member.id);
    toast.show({ title: `${member.user.name} removed from ${team.value?.name ?? "the team"}` });
    removeBusy.value = false;
    removing.value = undefined;
    await load();
    focusHeading("vitehub-team-members");
  }
  catch (error) {
    removeProblem.value = error instanceof Error ? error.message : `${member.user.name} was not removed. Try again.`;
    removeBusy.value = false;
  }
}

async function copy(invitation: ConsoleTeamInvitation): Promise<void> {
  if (isExpired(invitation.expiresAt)) {
    toast.show({ title: "This invite expired. Renew it to get a new link." });
    await load();
    return;
  }
  const copied = await navigator.clipboard.writeText(invitation.link).then(() => true, () => false);
  toast.show({ title: copied ? "Invite link copied" : "The browser blocked the clipboard. Allow it and try again." });
}
</script>

<template>
  <ConsoleSettings label="Members">
    <section v-if="manage" class="grid gap-3" aria-labelledby="vitehub-team-invite">
      <h2 id="vitehub-team-invite" class="vitehub-account-heading">Invite</h2>
      <form class="grid gap-1.5" novalidate @submit.prevent="invite">
        <div class="flex flex-wrap items-end gap-2">
          <label class="grid min-w-0 flex-1 basis-56 gap-1.5">
            <span class="vitehub-account-label">Email</span>
            <ConsoleInput id="vitehub-team-invite-email" v-model="email" type="email" autocomplete="off" placeholder="name@example.com" aria-describedby="vitehub-team-invite-help" :invalid="Boolean(inviteProblem)" :aria-invalid="Boolean(inviteProblem) || undefined" size="md" class="w-full" />
          </label>
          <label class="grid w-32 gap-1.5">
            <span class="vitehub-account-label">Role</span>
            <ConsoleSelect v-model="role" :items="roles" size="md" class="w-full" content-class="min-w-72" content-align="start" />
          </label>
          <div v-if="role === 'member'" class="grid min-w-0 basis-44 gap-1.5 max-sm:flex-1">
            <span id="vitehub-team-invite-access" class="vitehub-account-label">Access</span>
            <Button class="min-w-0 justify-between" data-variant="outline" data-size="md" type="button" aria-haspopup="dialog" aria-labelledby="vitehub-team-invite-access vitehub-team-invite-access-value" @click="editAccess()"><span id="vitehub-team-invite-access-value" data-slot="label" class="truncate">{{ inviteAccess ? summary(inviteAccess) : pendingInvite ? 'Keep current' : 'Choose access' }}</span><Icon name="i-lucide-sliders-horizontal" data-slot="trailingIcon" /></Button>
          </div>
          <Button class="justify-center max-sm:w-full" data-variant="solid" data-size="md" type="submit" :disabled="inviting" :aria-busy="inviting || undefined"><Icon v-if="inviting" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-user-plus" data-slot="leadingIcon" /><span data-slot="label">Create link</span></Button>
        </div>
        <p v-if="inviteProblem" id="vitehub-team-invite-help" role="alert" class="text-xs text-error">{{ inviteProblem }}</p>
        <p v-else id="vitehub-team-invite-help" class="text-xs text-muted">
          <template v-if="methods?.github">Use their GitHub email.</template>
          <template v-else-if="methods">Use the email on their existing Console account. A new passkey account has no email and cannot accept this invitation.</template>
          Send the link to the invitee.
        </p>
        <p v-if="pendingInvite?.role === 'member' && role === 'member'" class="text-xs text-muted">
          {{ pendingInvite.email }} has a pending invite with {{ summary(pendingInvite.access) }}. Create link renews it{{ inviteAccess ? ` and gives ${summary(inviteAccess)}` : ' and keeps that access' }}.
        </p>
      </form>
    </section>

    <section class="grid gap-3" aria-labelledby="vitehub-team-members">
      <h2 id="vitehub-team-members" tabindex="-1" class="vitehub-account-heading outline-none">
        Members <span v-if="details" class="vitehub-account-heading__count">{{ details.members.length }}</span>
      </h2>
      <p class="sr-only" role="status">{{ !details && !loadProblem ? 'Loading team members…' : '' }}</p>
      <p v-if="loadProblem" role="alert" class="text-sm text-error">{{ loadProblem }}</p>
      <ul class="vitehub-account-list">
        <template v-if="!details && !loadProblem">
          <li v-for="index in 2" :key="index" class="vitehub-account-list__row" aria-hidden="true">
            <div data-slot="skeleton" aria-hidden="true" class="size-7 rounded-full" />
            <div data-slot="skeleton" aria-hidden="true" class="h-3.5 w-40" />
          </li>
        </template>
        <li v-for="member in details?.members ?? []" :key="member.id" class="vitehub-account-list__row flex-wrap">
          <ConsoleAvatar :src="member.user.image ?? undefined" :alt="member.user.name" :text="initials(member.user.name)" size="sm" />
          <span class="grid min-w-0 flex-1 basis-40">
            <span class="text-sm font-medium break-words text-highlighted sm:truncate">
              {{ member.user.name }}<span v-if="member.user.id === account?.user.id" class="font-normal text-muted"> (you)</span>
            </span>
            <span class="text-xs break-all text-muted sm:truncate"><span :class="canChangeRole(member) ? 'max-sm:hidden' : undefined"><span class="capitalize">{{ member.role }}</span><template v-if="visibleEmail(member.user.email)"> · </template></span>{{ visibleEmail(member.user.email) }}</span>
            <span v-if="member.role === 'member'" class="text-xs text-muted sm:truncate">{{ summary(member.access) }}</span>
          </span>
          <div class="ms-auto flex items-center gap-3 empty:hidden max-sm:w-full max-sm:justify-end">
            <ConsoleTooltip v-if="manage && member.role === 'member'" text="Edit apps and sections">
              <Button class="vitehub-account-row-action" :aria-label="`Edit the apps and sections of ${member.user.name}`" aria-haspopup="dialog" data-variant="ghost" data-size="xs" data-square @click="editAccess(member)"><Icon name="i-lucide-sliders-horizontal" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleSelect v-if="canChangeRole(member)" :model-value="member.role" :items="roleItems" :aria-label="`Role of ${member.user.name}`" size="sm" class="w-28" content-align="end" @update:model-value="changeRole(member, $event)" />
            <ConsoleTooltip v-if="manage && member.role !== 'owner' && member.user.id !== account?.user.id" text="Remove from team">
              <Button class="vitehub-account-row-action" :aria-label="`Remove ${member.user.name}`" data-variant="ghost" data-size="xs" data-square @click="removing = member"><Icon name="i-lucide-user-minus" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
          </div>
        </li>
      </ul>
    </section>

    <section v-if="details?.invitations.length" class="grid gap-3" aria-labelledby="vitehub-team-invitations">
      <h2 id="vitehub-team-invitations" tabindex="-1" class="vitehub-account-heading outline-none">
        Pending invites <span class="vitehub-account-heading__count">{{ details.invitations.length }}</span>
      </h2>
      <ul class="vitehub-account-list">
        <li v-for="invitation in details.invitations" :key="invitation.id" class="vitehub-account-list__row flex-wrap">
          <span class="grid size-7 shrink-0 place-items-center rounded-full border border-dashed border-accented text-muted" aria-hidden="true"><Icon name="i-lucide-mail" class="size-3.5" /></span>
          <span class="grid min-w-0 flex-1 basis-40">
            <span class="text-sm break-all text-highlighted">{{ invitation.email }}</span>
            <span class="text-xs text-muted"><span class="capitalize">{{ invitation.role }}</span><template v-if="invitation.role === 'member'"> · {{ summary(invitation.access) }}</template> · {{ expires(invitation.expiresAt) }}</span>
          </span>
          <div class="ms-auto flex items-center gap-3 empty:hidden max-sm:w-full max-sm:justify-end">
            <ConsoleTooltip v-if="!isExpired(invitation.expiresAt)" text="Copy link">
              <Button class="vitehub-account-row-action" :aria-label="`Copy the invite link for ${invitation.email}`" data-variant="ghost" data-size="xs" data-square @click="copy(invitation)"><Icon name="i-lucide-copy" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleTooltip v-if="manage && (isOwner || invitation.role !== 'owner')" text="Renew and copy link">
              <Button class="vitehub-account-row-action" :aria-label="`Renew and copy the invite link for ${invitation.email}`" data-variant="ghost" data-size="xs" data-square @click="renew(invitation.id, invitation.email)"><Icon name="i-lucide-send" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleTooltip v-if="manage" text="Cancel invite">
              <Button class="vitehub-account-row-action" :aria-label="`Cancel the invite for ${invitation.email}`" data-variant="ghost" data-size="xs" data-square @click="cancel(invitation.id)"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
          </div>
        </li>
      </ul>
    </section>

    <ConsoleDialog
      :open="editing !== undefined"
      :title="editing?.member ? `Apps and sections of ${editing.member.user.name}` : 'Apps and sections of the invite'"
      :description="editing?.member ? `Choose what ${editing.member.user.name} reaches in ${team?.name ?? 'the team'}. Owners and admins always reach every app.` : 'The person gets this access when they accept. Owners and admins always reach every app.'"
      :dismissible="!accessBusy"
      :close="{ disabled: accessBusy }"
      @update:open="(value: boolean) => { if (!value) closeAccess(); }"
    >
      <template #body>
        <form id="vitehub-member-access" class="grid gap-3" @submit.prevent="saveAccess">
          <ConsoleMemberAccessEditor v-if="editing" v-model="draft" :apps="apps" :load-sections="loadSections" :disabled="accessBusy" />
          <p v-if="accessError" role="alert" class="text-sm text-error">{{ accessError }}</p>
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button data-variant="outline" data-size="sm" :disabled="accessBusy" @click="closeAccess"><span data-slot="label">Cancel</span></Button>
          <Button form="vitehub-member-access" data-variant="solid" data-size="sm" type="submit" :disabled="accessBusy || Boolean(draftProblem) || draftUnchanged" :aria-busy="accessBusy || undefined"><Icon v-if="accessBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ editing?.member ? 'Save access' : 'Use this access' }}</span></Button>
        </div>
      </template>
    </ConsoleDialog>

    <ConsoleDialog
      :open="roleChange !== undefined"
      :title="`Make ${roleChange?.member.user.name ?? ''} ${roleChange?.role ?? ''}?`"
      :description="`${roleChange?.member.user.name ?? 'This person'} now reaches ${roleChange ? summary(roleChange.member.access) : ''}. As ${roleChange?.role === 'owner' ? 'an owner' : 'an admin'}, they reach every app and section, and the Console removes these limits. Making them a member again gives every app.`"
      :dismissible="!roleBusy"
      :close="{ disabled: roleBusy }"
      @update:open="(value: boolean) => { if (!value && !roleBusy) roleChange = undefined; }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button data-variant="outline" data-size="sm" :disabled="roleBusy" @click="roleChange = undefined"><span data-slot="label">Cancel</span></Button>
          <Button data-variant="solid" data-size="sm" :disabled="roleBusy" :aria-busy="roleBusy || undefined" @click="confirmRole"><Icon v-if="roleBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ `Make ${roleChange?.role ?? ''}` }}</span></Button>
        </div>
      </template>
    </ConsoleDialog>

    <ConsoleDialog
      :open="removing !== undefined"
      :title="`Remove ${removing?.user.name ?? ''}?`"
      :description="`${removing?.user.name ?? 'This person'} can no longer open the apps of ${team?.name ?? 'the team'}. You can invite them again later.`"
      :dismissible="!removeBusy"
      :close="{ disabled: removeBusy }"
      @update:open="(value: boolean) => { if (!value) { removing = undefined; removeProblem = undefined; } }"
    >
      <template v-if="removeProblem" #body>
        <p role="alert" class="text-sm text-error">{{ removeProblem }}</p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <Button data-variant="outline" data-size="sm" :disabled="removeBusy" @click="removing = undefined; removeProblem = undefined"><span data-slot="label">Cancel</span></Button>
          <Button data-variant="solid" data-color="error" data-size="sm" :disabled="removeBusy" :aria-busy="removeBusy || undefined" @click="remove"><Icon v-if="removeBusy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ `Remove ${removing?.user.name ?? ''}` }}</span></Button>
        </div>
      </template>
    </ConsoleDialog>
  </ConsoleSettings>
</template>
