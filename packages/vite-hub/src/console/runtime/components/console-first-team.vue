<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { onMounted, ref, shallowRef } from "vue";

import type { ConsoleTrashItem } from "../client/account";
import { createConsoleTeam, listConsoleTrash, restoreConsoleTrashItem, switchConsoleTeam } from "../client/account";
import { reloadConsoleAccount, signOutConsole } from "../client/project-session";
import ConsoleTeamCreate from "./console-team-create.vue";

const open = ref(false);
const busy = ref(false);
const problem = ref<string>();
const archived = shallowRef<ConsoleTrashItem[]>([]);

onMounted(async () => {
  try {
    archived.value = (await listConsoleTrash()).filter(item => item.kind === "team");
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Your teams in Trash did not load.";
  }
});

async function restore(team: ConsoleTrashItem) {
  busy.value = true;
  try {
    await restoreConsoleTrashItem(team);
    await switchConsoleTeam(team.id);
    reloadConsoleAccount();
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = false;
  }
}

async function personal() {
  busy.value = true;
  try {
    await createConsoleTeam("Personal");
    reloadConsoleAccount();
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = false;
  }
}
</script>

<template>
  <div class="grid gap-2">
    <h1 class="vitehub-project-gate__title">Who will use this Console?</h1>
    <p class="vitehub-project-gate__text">ViteHub brings your apps together in one place. Start with a team called Personal or give your team a name. You can invite people later.</p>
  </div>
  <div class="flex flex-wrap gap-2">
    <Button data-size="sm" data-variant="outline" :disabled="busy" @click="personal">Just me</Button>
    <Button data-size="sm" data-variant="solid" :disabled="busy" @click="open = true">Create a team</Button>
  </div>
  <p v-if="problem" role="alert" class="text-sm text-error">{{ problem }}</p>
  <section v-if="archived.length" class="grid gap-2" aria-labelledby="vitehub-first-team-trash">
    <h2 id="vitehub-first-team-trash" class="vitehub-project-gate__text">Your teams in Trash keep their apps and members. Restore one to open it again.</h2>
    <ul class="vitehub-account-list">
      <li v-for="team in archived" :key="team.id" class="vitehub-account-list__row">
        <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">{{ team.name }}</span>
        <Button data-size="xs" data-variant="outline" :aria-label="`Restore ${team.name}`" :disabled="busy" @click="restore(team)">Restore</Button>
      </li>
    </ul>
  </section>
  <p class="vitehub-project-gate__text">Already invited? Open your invitation link to join without creating a team.</p>
  <Button class="justify-self-start" data-size="sm" data-variant="ghost" :disabled="busy" @click="signOutConsole()">Sign out</Button>
  <ConsoleTeamCreate v-model:open="open" />
</template>
