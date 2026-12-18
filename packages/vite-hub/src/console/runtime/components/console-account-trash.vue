<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, onMounted, ref, shallowRef } from "vue";

import type { ConsoleTrashItem } from "../client/account";
import { listConsoleTrash, purgeConsoleTrashItem, restoreConsoleTrashItem } from "../client/account";
import { consoleAppIdentity } from "../client/app-identity";
import { canManageConsoleProjects, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { useConsoleToast } from "../client/toast";
import ConsoleAppLogo from "./console-app-logo.vue";
import ConsoleBadge from "./console-badge.vue";
import ConsoleConfirm from "./console-confirm.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSettings from "./console-settings.vue";

const projects = useConsoleProjects();
const toast = useConsoleToast();
const account = computed(() => projects.account.value);
const manage = computed(() => account.value ? canManageConsoleProjects(account.value) : false);

const items = shallowRef<ConsoleTrashItem[]>();
const loadProblem = ref<string>();
const restoring = shallowRef<ConsoleTrashItem>();
const purging = shallowRef<ConsoleTrashItem>();
const purgeOpen = ref(false);
const purgeBusy = ref(false);
const purgeProblem = ref<string>();

async function load(): Promise<void> {
  loadProblem.value = undefined;
  try {
    items.value = await listConsoleTrash();
  }
  catch (error) {
    loadProblem.value = error instanceof Error ? error.message : "Trash did not load.";
  }
}

onMounted(load);

function logo(item: ConsoleTrashItem) {
  return item.url === null
    ? { name: item.name, host: "", letter: item.name.trim().charAt(0).toUpperCase() || "T" }
    : consoleAppIdentity({ id: item.id, url: item.url }, item.name);
}

function archivedBy(item: ConsoleTrashItem): string {
  if (item.archivedBy.id === account.value?.user.id) return "you";
  return item.archivedBy.name ?? "a person who left";
}

async function restore(item: ConsoleTrashItem): Promise<void> {
  if (restoring.value) return;
  restoring.value = item;
  try {
    await restoreConsoleTrashItem(item);
    reloadConsoleAccount("trash");
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : `Couldn't restore ${item.name}. Try again.`);
    restoring.value = undefined;
  }
}

function askPurge(item: ConsoleTrashItem): void {
  purging.value = item;
  purgeProblem.value = undefined;
  purgeOpen.value = true;
}

async function purge(): Promise<void> {
  const item = purging.value;
  if (!item || purgeBusy.value) return;
  purgeBusy.value = true;
  purgeProblem.value = undefined;
  try {
    await purgeConsoleTrashItem(item);
    items.value = items.value?.filter(found => found !== item);
    purgeOpen.value = false;
    toast.show({ title: `${item.name} deleted forever` });
  }
  catch (error) {
    purgeProblem.value = error instanceof Error ? error.message : `${item.name} was not deleted. Try again.`;
  }
  purgeBusy.value = false;
}
</script>

<template>
  <ConsoleSettings label="Trash">
    <section class="grid gap-3" aria-labelledby="vitehub-account-title">
      <p class="text-sm text-pretty text-muted">Apps and teams in Trash keep their data. Nothing leaves Trash on its own.</p>
      <p class="sr-only" role="status">{{ !items && !loadProblem ? 'Loading Trash…' : '' }}</p>
      <div v-if="loadProblem" role="alert" class="flex items-center gap-2 text-sm text-error">
        {{ loadProblem }}
        <Button data-variant="ghost" data-size="xs" @click="load()"><span data-slot="label">Retry</span></Button>
      </div>
      <ConsoleEmpty
        v-else-if="items && !items.length"
        variant="naked"
        class="py-16"
        icon="i-lucide-trash-2"
        title="Trash is empty"
        :description="manage ? 'An app or a team that you move to Trash stays here until you restore it or delete it forever.' : 'Only owners and admins of a team see its apps in Trash.'"
      />
      <ul v-else class="vitehub-account-list">
        <li v-if="!items" class="vitehub-account-list__row" aria-hidden="true">
          <div data-slot="skeleton" aria-hidden="true" class="size-6.5 shrink-0" />
          <span class="grid flex-1 gap-1.5 py-0.5">
            <div data-slot="skeleton" aria-hidden="true" class="h-3.5 w-32" />
            <div data-slot="skeleton" aria-hidden="true" class="h-3 w-56" />
          </span>
        </li>
        <li v-for="item in items ?? []" :key="`${item.kind}:${item.id}`" class="vitehub-account-list__row flex-wrap">
          <ConsoleAppLogo :app="logo(item)" />
          <span class="grid min-w-0 flex-1 basis-40">
            <span class="flex min-w-0 items-center gap-2">
              <span class="truncate text-sm font-medium text-highlighted">{{ item.name }}</span>
              <ConsoleBadge size="sm" :label="item.kind === 'app' ? 'App' : 'Team'" />
            </span>
            <span class="text-xs text-muted">Moved to Trash by {{ archivedBy(item) }} <ConsoleRelativeTime :value="new Date(item.archivedAt).toISOString()" /></span>
          </span>
          <div class="ms-auto flex items-center gap-2 max-sm:w-full max-sm:justify-end">
            <Button data-variant="outline" data-size="xs" :aria-label="`Restore ${item.name}`" :disabled="restoring !== undefined" :aria-busy="restoring === item || undefined" @click="restore(item)"><Icon v-if="restoring === item" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Restore</span></Button>
            <Button v-if="item.purgeable" data-variant="outline" data-size="xs" :aria-label="`Delete ${item.name} forever`" :disabled="restoring !== undefined" @click="askPurge(item)"><span data-slot="label">Delete forever</span></Button>
          </div>
        </li>
      </ul>
    </section>

    <ConsoleConfirm
      v-model:open="purgeOpen"
      :title="`Delete ${purging?.name ?? 'this item'} forever?`"
      confirm-label="Delete forever"
      destructive
      :loading="purgeBusy"
      @confirm="purge"
    >
      <p>{{ purging?.kind === 'team' ? 'The team loses its members, invitations, team-bound API keys, and the apps in its Trash.' : 'The app loses its key and its hosted comment threads and replies.' }} You cannot undo this.</p>
      <p v-if="purgeProblem" role="alert" class="text-error">{{ purgeProblem }}</p>
    </ConsoleConfirm>
  </ConsoleSettings>
</template>
