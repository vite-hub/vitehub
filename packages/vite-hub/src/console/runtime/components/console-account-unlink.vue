<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { forgetConsoleProject, useConsoleProjects } from "../client/project-session";
import ConsoleDialog from "./console-dialog.vue";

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
        <UButton color="neutral" variant="outline" label="Cancel" :disabled="busy" @click="open = false" />
        <UButton color="error" label="Unlink and delete comments" :loading="busy" @click="unlink" />
      </div>
    </template>
  </ConsoleDialog>
</template>
