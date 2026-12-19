<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, watch } from "vue";

import { deleteConsoleInvocation, startConsoleAgentInvocation } from "../client/invocation";
import Icon from "./console-icon.vue";
import ConsolePopover from "./console-popover.vue";
import ConsoleTooltip from "./console-tooltip.vue";

export type ConsoleSessionRerun =
  | { available: true; invokerProfileId?: string; prompt: string }
  | { available: false; reason: string };

const props = defineProps<{
  agent: string;
  agentsBase: string;
  apiBase: string;
  deletable: boolean;
  deleteUnavailableReason?: string;
  id: string;
  rerun: ConsoleSessionRerun;
}>();

const emit = defineEmits<{
  deleted: [id: string];
  started: [invocation: { agent: string; id: string }];
}>();

const pending = ref<"delete" | "rerun">();
const error = ref<string>();
const confirmOpen = ref(false);

const rerunUnavailable: Record<string, string> = {
  "invocation-ingested": "Rerun is unavailable: this session was ingested, not started here",
  "invocation-not-terminal": "Rerun is available after the session finishes",
  "replay-metadata-unavailable": "Rerun is unavailable: the session has no complete replay metadata",
  "input-has-context": "Rerun is unavailable: this session received trusted invocation context",
  "input-has-run-metadata": "Rerun is unavailable: this session received runtime run metadata",
  "input-has-abort-signal": "Rerun is unavailable: this session received a cancellation signal",
  "input-prompt-changed": "Rerun is unavailable: input preparation changed the prompt",
  "input-has-dry-run": "Rerun is unavailable: this session ran in dry-run mode",
  "input-has-timeout": "Rerun is unavailable: this session received a timeout",
  "input-has-invoker": "Rerun is unavailable: this session received a direct invoker identity",
  "input-has-options": "Rerun is unavailable: this session received call options",
  "input-has-data": "Rerun is unavailable: this session received structured input",
  "input-redacted": "Rerun is unavailable: the recorded input or Invoker Profile was redacted",
  "input-has-messages": "Rerun is unavailable: this session received messages or attachments",
  "input-not-captured": "Rerun is unavailable: the prompt was not recorded",
  "input-truncated": "Rerun is unavailable: the recorded prompt is incomplete",
  "invoker-profile-unavailable": "Rerun is unavailable: the recorded Invoker Profile is no longer configured",
};
const rerunLabel = computed(() => {
  if (props.rerun.available) return "Rerun with the same prompt";
  return Object.hasOwn(rerunUnavailable, props.rerun.reason)
    ? rerunUnavailable[props.rerun.reason]!
    : "Rerun is unavailable for this session";
});
const deleteLabel = computed(() =>
  props.deletable ? "Delete session" : props.deleteUnavailableReason === "store-delete-unavailable"
    ? "Delete is unavailable: the invocation store does not support deletion"
    : "Delete is available after the session finishes",
);

watch(
  () => props.id,
  () => {
    error.value = undefined;
    confirmOpen.value = false;
  },
);

function message(value: unknown, fallback: string): string {
  return value instanceof Error && value.message ? value.message : fallback;
}

async function rerunInvocation(): Promise<void> {
  if (pending.value || !props.rerun.available) return;
  const { agent, id } = props;
  pending.value = "rerun";
  error.value = undefined;
  try {
    const started = await startConsoleAgentInvocation(
      { agent, base: props.agentsBase, invokerProfileId: props.rerun.invokerProfileId },
      { text: props.rerun.prompt },
    );
    if (props.id === id) emit("started", started);
  } catch (value) {
    if (props.id === id) error.value = message(value, "The session could not be rerun.");
  } finally {
    pending.value = undefined;
  }
}

async function deleteInvocation(): Promise<void> {
  if (pending.value || !props.deletable) return;
  const { id } = props;
  pending.value = "delete";
  error.value = undefined;
  try {
    await deleteConsoleInvocation(props.apiBase, id);
    confirmOpen.value = false;
    emit("deleted", id);
  } catch (value) {
    if (props.id === id) error.value = message(value, "The session could not be deleted.");
  } finally {
    pending.value = undefined;
  }
}
</script>

<template>
  <span
    v-if="error"
    data-slot="session-action-error"
    role="alert"
    class="max-w-56 truncate text-xs text-error"
    :title="error"
  >{{ error }}</span>
  <ConsoleTooltip :text="rerunLabel">
    <Button
      data-part="session-rerun"
      :aria-label="rerunLabel"
      data-variant="ghost"
      data-size="xs"
      data-square
      :disabled="!props.rerun.available || Boolean(pending)"
      @click="rerunInvocation"
    >
      <Icon name="i-lucide-rotate-ccw" data-slot="leadingIcon" />
    </Button>
  </ConsoleTooltip>
  <ConsolePopover
    v-model:open="confirmOpen"
    align="end"
    :collision-padding="12"
    content-class="w-64 max-w-[calc(100vw-1.5rem)] p-3"
  >
    <ConsoleTooltip :text="deleteLabel">
      <Button
        data-part="session-delete"
        :aria-label="deleteLabel"
        data-variant="ghost"
        data-size="xs"
        data-square
        :disabled="!deletable || Boolean(pending)"
      >
        <Icon name="i-lucide-trash-2" data-slot="leadingIcon" />
      </Button>
    </ConsoleTooltip>
    <template #content>
      <div class="grid gap-3">
        <p class="text-sm">Delete this session and its usage record?</p>
        <div class="flex justify-end gap-1">
          <Button data-variant="ghost" data-size="xs" @click="confirmOpen = false"><span data-slot="label">Cancel</span></Button>
          <Button
            data-part="session-delete-confirm"
            data-variant="soft"
            data-color="error"
            data-size="xs"
            :disabled="Boolean(pending)"
            @click="deleteInvocation"
          >
            <span data-slot="label">Delete</span>
          </Button>
        </div>
      </div>
    </template>
  </ConsolePopover>
</template>
