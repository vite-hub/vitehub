<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { ref } from "vue";

import { createConsoleTeam } from "../client/account";
import { reloadConsoleAccount, signOutConsole } from "../client/project-session";
import ConsoleTeamCreate from "./console-team-create.vue";

const open = ref(false);
const busy = ref(false);
const problem = ref<string>();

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
  <p class="vitehub-project-gate__text">Already invited? Open your invitation link to join without creating a team.</p>
  <Button class="justify-self-start" data-size="sm" data-variant="ghost" :disabled="busy" @click="signOutConsole()">Sign out</Button>
  <ConsoleTeamCreate v-model:open="open" />
</template>
