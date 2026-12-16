<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { ref } from "vue";
import { ConsoleRequestError, requestConsoleOperation } from "../client/request";
import type { ConsoleSkillPin } from "../skills";
import ConsoleSelect from "./console-select.vue";

const props = defineProps<{ agent: string; pin: ConsoleSkillPin }>();
const emit = defineEmits<{ refresh: [] }>();
const selected = ref(props.pin.revision);
const saving = ref(false);
const error = ref("");

async function select(revision: string) {
  saving.value = true;
  error.value = "";
  try {
    await requestConsoleOperation("skills.select", {
      agent: props.agent, path: props.pin.path, expected: props.pin.revision, revision,
    });
    emit("refresh");
  } catch (cause) {
    selected.value = props.pin.revision;
    error.value = cause instanceof ConsoleRequestError ? cause.message : "Could not change the revision. Refresh Skills and try again.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm wrap-anywhere">
    <div class="grid min-w-0 gap-1">
      <span class="font-medium text-highlighted">{{ pin.name }}</span>
      <code class="text-xs text-muted">{{ pin.path }}</code>
    </div>
    <div v-if="pin.unavailable" class="flex items-center gap-2 text-xs">
      Revisions unavailable
      <Button data-variant="outline" data-size="sm" @click="emit('refresh')">Retry</Button>
    </div>
    <div v-else-if="pin.choices?.length" class="flex min-w-0 flex-wrap items-center gap-2">
      <ConsoleSelect v-model="selected" :aria-label="`Revision for ${pin.name}`" :items="pin.choices" :disabled="saving" class="w-44 max-w-full" @update:model-value="error = ''" />
      <Button v-if="selected !== pin.revision" data-size="sm" :disabled="saving" @click="select(selected)">Apply</Button>
      <Button v-else-if="pin.previous" data-variant="outline" data-size="sm" class="max-w-full" :disabled="saving" @click="select(pin.previous)"><span data-slot="label" class="truncate">Roll back to {{ pin.previous }}</span></Button>
    </div>
    <code v-else class="text-xs">{{ pin.revision }}</code>
    <p v-if="saving" role="status" class="w-full text-xs text-muted">Checking revision…</p>
    <p v-else-if="error" role="alert" class="w-full text-xs text-error">{{ error }}</p>
  </li>
</template>
