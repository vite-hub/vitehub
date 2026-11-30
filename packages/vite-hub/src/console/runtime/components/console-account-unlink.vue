<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, watch } from "vue";

import { forgetConsoleProject, useConsoleProjects } from "../client/project-session";
import ConsoleDialog from "./console-dialog.vue";
import Icon from "./console-icon.vue";

const props = defineProps<{ projectId: string, name: string }>();
const open = defineModel<boolean>("open", { required: true });

const { account } = useConsoleProjects();
const keyed = computed(() => Boolean(account.value?.projects.find(project => project.id === props.projectId)?.publicKey));
const busy = ref(false);
const problem = ref<string>();

watch(open, () => {
  busy.value = false;
  problem.value = undefined;
});

async function unlink(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = undefined;
  try {
    await forgetConsoleProject(props.projectId);
  }
  catch {
    problem.value = `${props.name} was not unlinked. Check the connection and try again.`;
    busy.value = false;
  }
}
</script>

<template>
  <ConsoleDialog
    v-model:open="open"
    :title="`Unlink ${name}?`"
    :description="`${keyed ? 'The Console key stops working. ' : ''}Hosted comment threads and replies for this app are permanently deleted.`"
    :dismissible="!busy"
    :close="{ disabled: busy }"
  >
    <template v-if="problem" #body>
      <p role="alert" class="text-[13px] text-error">{{ problem }}</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="outline" data-size="sm" :disabled="busy" @click="open = false"><span data-slot="label">Cancel</span></Button>
        <Button data-variant="solid" data-color="error" data-size="sm" :disabled="busy" :aria-busy="busy || undefined" @click="unlink"><Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Unlink and delete comments</span></Button>
      </div>
    </template>
  </ConsoleDialog>
</template>
