<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, inject, ref, watch } from "vue";

import { consoleAppearanceKey, consoleAppearanceOptions, consoleAppearances } from "../client/appearance";
import { createConsoleTeam, switchConsoleTeam } from "../client/account";
import { reloadConsoleAccount, showConsoleAccountPage, signOutConsole, useConsoleProjects } from "../client/project-session";
import { consoleDocsItem } from "../client/sidebar";
import { useConsoleToast } from "../client/toast";
import ConsoleField from "./console-field.vue";
import ConsoleSidebarItem from "./console-sidebar-item.vue";
import Icon from "./console-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";
import ConsoleAvatar from "./console-avatar.vue";

defineProps<{ current?: boolean }>();

const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);
const creating = ref(false);
const teamName = ref("");
const busy = ref(false);
const problem = ref<string>();

const label = computed(() => account.value?.user.name || "Account");
const initials = computed(() => label.value.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase());
const email = computed(() => account.value?.hasEmail ? account.value.user.email : undefined);
const appearance = inject(consoleAppearanceKey, undefined);
const appearanceItems = computed<ConsoleMenuItem[]>(() => appearance
  ? [{
      icon: consoleAppearanceOptions[appearance.preference.value].icon,
      label: "Theme",
      children: consoleAppearances.map((option): ConsoleMenuItem => ({
        type: "checkbox",
        icon: consoleAppearanceOptions[option].icon,
        label: consoleAppearanceOptions[option].label,
        checked: appearance.preference.value === option,
        onSelect: () => appearance.select(option),
      })),
    }]
  : []);

watch(creating, () => {
  teamName.value = "";
  problem.value = undefined;
  busy.value = false;
});

const identityItems = computed<ConsoleMenuItem[]>(() => [{ type: "label", label: label.value }, ...(email.value ? [{ type: "label" as const, label: email.value }] : [])]);
const teamItems = computed<ConsoleMenuItem[]>(() => [
  { type: "label", label: "Teams" },
  ...(account.value?.teams ?? []).map((item): ConsoleMenuItem => ({
    type: "checkbox",
    label: item.name,
    description: item.owner,
    checked: item.id === account.value?.teamId,
    onSelect: () => {
      if (item.id !== account.value?.teamId) void switchConsoleTeam(item.id).then(reloadConsoleAccount, error => toast.show({ title: error instanceof Error ? error.message : "Try again." }));
    },
  })),
  { icon: "i-lucide-plus", label: "Create team", onSelect: () => { creating.value = true; } },
]);
const signOutItems: ConsoleMenuItem[] = [{ icon: "i-lucide-log-out", label: "Sign out", onSelect: () => void signOutConsole().catch(error => toast.show({ title: error instanceof Error ? error.message : "Try again." })) }];

const items = computed<ConsoleMenuItem[][]>(() => {
  if (!account.value) return [[...appearanceItems.value, consoleDocsItem]];
  return [
    identityItems.value,
    teamItems.value,
    [
      { icon: "i-lucide-layout-grid", label: "All apps", onSelect: () => showConsoleAccountPage("home") },
      { icon: "i-lucide-users", label: "Members", onSelect: () => showConsoleAccountPage("team") },
      { icon: "i-lucide-settings", label: "Team settings", onSelect: () => showConsoleAccountPage("team-settings") },
      { icon: "i-lucide-circle-user", label: "Account settings", onSelect: () => showConsoleAccountPage("settings") },
      ...appearanceItems.value,
      consoleDocsItem,
    ],
    signOutItems,
  ].filter(group => group.length);
});

async function create(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = undefined;
  try {
    await createConsoleTeam(teamName.value);
    reloadConsoleAccount();
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = false;
  }
}
</script>

<template>
  <ConsoleMenu size="sm" :items="items" :content="{ side: 'top', align: 'start', sideOffset: 4 }" :ui="{ content: 'w-60' }">
    <ConsoleSidebarItem :label="label" :current="current">
      <template #icon><ConsoleAvatar :src="account?.user.image ?? undefined" :alt="label" :text="initials" size="2xs" /></template>
      <template #trailing>
        <Icon name="i-lucide-chevrons-up-down" class="vitehub-sidebar__fade size-3.5 shrink-0 text-dimmed" aria-hidden="true" />
      </template>
    </ConsoleSidebarItem>
  </ConsoleMenu>

  <ConsoleDialog v-model:open="creating" title="Create team" description="Teams share their linked apps. You will be the owner.">
    <template #body>
      <form id="vitehub-account-team" class="grid gap-3" @submit.prevent="create">
        <ConsoleField label="Team name" required>
          <ConsoleInput v-model="teamName" required class="w-full" autofocus />
        </ConsoleField>
        <p v-if="problem" role="alert" class="text-[13px] text-error">{{ problem }}</p>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="outline" data-size="sm" @click="creating = false"><span data-slot="label">Cancel</span></Button>
        <Button form="vitehub-account-team" data-variant="solid" data-size="sm" type="submit" :disabled="busy" :aria-busy="busy || undefined"><Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Create team</span></Button>
      </div>
    </template>
  </ConsoleDialog>
</template>

