<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, watch } from "vue";

import { listConsoleTeams, moveConsoleAccountProject } from "../client/account";
import type { ConsoleTeamEntry } from "../client/account";
import { reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import ConsoleDialog from "./console-dialog.vue";
import Icon from "./console-icon.vue";
import ConsoleSelect from "./console-select.vue";

const props = defineProps<{ projectId: string, name: string }>();
const open = defineModel<boolean>("open", { required: true });

const { account } = useConsoleProjects();
const teams = ref<ConsoleTeamEntry[]>([]);
const target = ref<string>();
const busy = ref(false);
const problem = ref<string>();

const targets = computed(() => teams.value
  .filter(team => team.id !== account.value?.teamId && (team.roles.includes("owner") || team.roles.includes("admin")))
  .map(team => ({ label: `${team.name} (${team.slug})`, value: team.id })));
const targetName = computed(() => targets.value.find(item => item.value === target.value)?.label);

watch(open, async (value) => {
  busy.value = false;
  problem.value = undefined;
  target.value = undefined;
  if (!value) return;
  try {
    teams.value = await listConsoleTeams();
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Your teams did not load.";
  }
});

async function move(): Promise<void> {
  if (busy.value || !target.value) return;
  busy.value = true;
  problem.value = undefined;
  try {
    await moveConsoleAccountProject(props.projectId, target.value);
    reloadConsoleAccount();
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : `${props.name} was not moved. Try again.`;
    busy.value = false;
  }
}
</script>

<template>
  <ConsoleDialog
    v-model:open="open"
    :title="`Move ${name}?`"
    description="Members of this team who are not in the target team lose access to the app. API keys of this team that name the app lose it."
    :dismissible="!busy"
    :close="{ disabled: busy }"
  >
    <template #body>
      <div class="grid gap-3">
        <label class="grid gap-1.5">
          <span class="vitehub-account-label">Target team</span>
          <ConsoleSelect v-model="target" :items="targets" :disabled="busy || !targets.length" placeholder="Choose a team" size="md" class="w-full" content-align="start" />
        </label>
        <p v-if="!targets.length && !problem" class="text-xs text-muted">You need to be an owner or admin of another team to move the app there.</p>
        <p v-if="problem" role="alert" class="text-sm text-error">{{ problem }}</p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="outline" data-size="sm" :disabled="busy" @click="open = false"><span data-slot="label">Cancel</span></Button>
        <Button data-variant="solid" data-color="error" data-size="sm" :disabled="busy || !target" :aria-busy="busy || undefined" @click="move"><Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ targetName ? `Move to ${targetName}` : "Move app" }}</span></Button>
      </div>
    </template>
  </ConsoleDialog>
</template>
