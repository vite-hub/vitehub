<script setup lang="ts">
import { computed, inject } from "vue";

import { consoleAppearanceKey, consoleAppearanceOptions, consoleAppearances } from "../client/appearance";
import { consoleExportItem } from "../client/download";
import { openConsoleTeam, showConsoleAccountPage, signOutConsole, useConsoleProjects } from "../client/project-session";
import { consoleDocsItem } from "../client/sidebar";
import { useConsoleToast } from "../client/toast";
import ConsoleSidebarItem from "./console-sidebar-item.vue";
import Icon from "./console-icon.vue";
import ConsoleMenu from "./console-menu.vue";
import type { ConsoleMenuItem } from "./console-overlay";
import ConsoleAvatar from "./console-avatar.vue";

defineProps<{ current?: boolean; iconOnly?: boolean }>();

const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);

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

const identityItems = computed<ConsoleMenuItem[]>(() => [{ type: "label", label: label.value }, ...(email.value ? [{ type: "label" as const, label: email.value }] : [])]);
const signOutItems: ConsoleMenuItem[] = [{ icon: "i-lucide-log-out", label: "Sign out", onSelect: () => void signOutConsole().catch(error => toast.show({ title: error instanceof Error ? error.message : "Try again." })) }];

const items = computed<ConsoleMenuItem[][]>(() => {
  if (!account.value) return [[...appearanceItems.value, consoleExportItem, consoleDocsItem]];
  const personal = account.value.hiddenPersonalTeamId;
  return [
    identityItems.value,
    [
      ...(personal ? [{
        icon: "i-lucide-user",
        label: "Open Personal",
        onSelect: () => void openConsoleTeam(personal, projects.home).catch(error => toast.error(error.message)),
      }] : []),
      { icon: "i-lucide-circle-user", label: "Account settings", onSelect: () => showConsoleAccountPage("settings") },
      { icon: "i-lucide-plug", label: "Connect your AI", onSelect: () => showConsoleAccountPage("settings", "connect-ai") },
      ...appearanceItems.value,
      consoleExportItem,
      consoleDocsItem,
    ],
    signOutItems,
  ].filter(group => group.length);
});
</script>

<template>
  <ConsoleMenu size="sm" :items="items" :content="{ side: 'top', align: 'start', sideOffset: 4 }" :ui="{ content: 'w-60' }">
    <ConsoleSidebarItem :label="label" :current="current" :icon-only="iconOnly">
      <template #icon><ConsoleAvatar :src="account?.user.image ?? undefined" :alt="label" :text="initials" size="2xs" /></template>
      <template #trailing>
        <Icon name="i-lucide-chevrons-up-down" class="vitehub-sidebar__fade size-3.5 shrink-0 text-dimmed" aria-hidden="true" />
      </template>
    </ConsoleSidebarItem>
  </ConsoleMenu>
</template>

