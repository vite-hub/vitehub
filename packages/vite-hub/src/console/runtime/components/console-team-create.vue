<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { Field, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { ref, watch } from "vue";

import { createConsoleTeam } from "../client/account";
import { reloadConsoleAccount } from "../client/project-session";
import Icon from "./console-icon.vue";

const open = defineModel<boolean>("open", { required: true });

const teamName = ref("");
const logo = ref("");
const busy = ref(false);
const problem = ref<string>();

watch(open, () => {
  teamName.value = "";
  logo.value = "";
  problem.value = undefined;
  busy.value = false;
});

async function create(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = undefined;
  try {
    await createConsoleTeam(teamName.value, logo.value.trim());
    reloadConsoleAccount();
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = false;
  }
}
</script>

<template>
  <!-- A ui-sdk scope root. The dialog renders here, in the top layer, so the kit styles reach it. -->
  <div class="ui-sdk contents">
    <Dialog v-model:open="open">
      <DialogBackdrop class="bg-black/40 dark:bg-black/60" />
      <DialogContent initial-focus="#vitehub-team-create-name" class="bg-default text-sm text-default">
        <DialogTitle>Create team</DialogTitle>
        <DialogDescription>A team shares its apps with its members. You will be the owner.</DialogDescription>
        <form id="vitehub-team-create" class="grid gap-3" @submit.prevent="create">
          <Field>
            <FieldLabel>Team name</FieldLabel>
            <Input id="vitehub-team-create-name" v-model="teamName" name="team" autocomplete="off" required />
          </Field>
          <Field>
            <FieldLabel>Logo URL (optional)</FieldLabel>
            <Input v-model="logo" type="url" pattern="https://.*" maxlength="2048" placeholder="https://example.com/logo.png" />
          </Field>
          <p v-if="problem" role="alert" class="text-sm text-error">{{ problem }}</p>
        </form>
        <div data-slot="dialog-footer">
          <Button data-variant="outline" :disabled="busy" @click="open = false">Cancel</Button>
          <Button type="submit" form="vitehub-team-create" data-variant="solid" :disabled="busy || !teamName.trim()">
            <Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" class="size-4 shrink-0" aria-hidden="true" />
            Create team
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
