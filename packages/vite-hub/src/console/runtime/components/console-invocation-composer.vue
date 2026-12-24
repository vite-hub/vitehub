<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { PromptInput, PromptInputAttach, PromptInputAttachments, PromptInputTextarea, PromptInputToolbar } from "@vite-hub/ui";
import type { FileUIPart } from "ai";
import { computed, ref, watch } from "vue";

import { consoleBytes } from "../client/format";
import { startConsoleAgentInvocation, useConsoleInvocationTarget } from "../client/invocation";
import { ConsoleRequestError } from "../client/request";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleAlert from "./console-alert.vue";

interface ConsoleAgentProfile {
  id: string;
  label?: string;
}

const props = defineProps<{
  agent: string;
  base: string;
  profiles: ConsoleAgentProfile[];
}>();

const emit = defineEmits<{
  started: [invocation: { agent: string; id: string }];
}>();

const draft = ref("");
const files = ref<FileUIPart[]>([]);
const error = ref<unknown>();
const loading = ref(false);
const selectedProfileId = ref<string>();
const captureTarget = useConsoleInvocationTarget(() => ({
  agent: props.agent,
  base: props.base,
  invokerProfileId: selectedProfileId.value,
}));
const profileItems = computed(() =>
  props.profiles.map((profile) => ({ label: profile.label || profile.id, value: profile.id })),
);

watch(
  () => [props.agent, ...props.profiles.map((profile) => profile.id)],
  () => {
    if (!props.profiles.some((profile) => profile.id === selectedProfileId.value)) {
      selectedProfileId.value = props.profiles[0]?.id;
    }
  },
  { immediate: true },
);

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : "The Agent invocation could not be started.";
}

const maximumImageBytes = 10 * 1024 * 1024;

function filterFiles(selected: readonly File[]): readonly File[] {
  const accepted = selected.filter(file => ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type));
  if (accepted.length !== selected.length) error.value = new Error("Use a PNG, JPEG, WebP, or GIF image. Other files are not supported by this Console input yet.");
  if (accepted.some(file => file.size > maximumImageBytes)) {
    error.value = new Error(`Images must be at most ${consoleBytes(maximumImageBytes)}.`);
  }
  return accepted.filter(file => file.size <= maximumImageBytes);
}

async function submit(message: { text: string; files?: readonly FileUIPart[] }): Promise<void> {
  if (loading.value || (!message.text.trim() && !message.files?.length)) return;
  loading.value = true;
  error.value = undefined;
  const { target, isCurrent } = captureTarget();
  try {
    const started = await startConsoleAgentInvocation(target, message);
    if (isCurrent()) {
      draft.value = "";
      files.value = [];
      emit("started", started);
    }
  } catch (value) {
    if (isCurrent()) error.value = value;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="console-invocation-composer shrink-0 bg-default px-3 pb-4 pt-2 sm:px-5 sm:pb-5">
    <div class="mx-auto grid w-full max-w-3xl gap-2">
      <ConsoleState
        v-if="error instanceof ConsoleRequestError"
        compact
        :error="error"
        title="Could not start Agent"
      />
      <ConsoleAlert
        v-else-if="error"
        color="error"
        icon="i-lucide-circle-alert"
        title="Could not start Agent"
        :description="errorMessage(error)"
      />
      <div class="console-invocation-composer__surface relative min-w-0">
        <PromptInput
          v-model="draft"
          v-model:files="files"
          aria-label="Test this Agent"
          accept="image/png,image/jpeg,image/webp,image/gif"
          @error="error = $event.error"
          class="console-invocation-composer__prompt"
          :filter-files="filterFiles"
          :placeholder="`Message ${agent}…`"
          :status="loading ? 'submitted' : 'ready'"
          @submit="submit"
        >
          <template #default="{ canSubmit }">
            <PromptInputAttachments data-export-omit />
            <PromptInputTextarea />
            <PromptInputToolbar>
              <PromptInputAttach />
              <div class="console-invocation-composer__context flex min-w-0 items-center gap-0.5 text-xs text-muted">
                <span class="flex h-7 min-w-0 items-center gap-1.5 px-2">
                  <Icon class="size-4 shrink-0 opacity-70" name="i-lucide-bot" />
                  <span class="truncate">{{ agent }}</span>
                </span>
                <template v-if="profiles.length > 1">
                  <span class="mx-0.5 h-4 w-px shrink-0 bg-default" aria-hidden="true" />
                  <ConsoleSelect
                    v-model="selectedProfileId"
                    aria-label="Invoker profile"
                    :items="profileItems"
                    variant="ghost"
                  />
                </template>
                <template v-else-if="profiles[0]?.label">
                  <span class="mx-0.5 h-4 w-px shrink-0 bg-default" aria-hidden="true" />
                  <span class="flex h-7 items-center truncate px-2">{{ profiles[0].label }}</span>
                </template>
              </div>
              <!-- While the Agent starts, this button shows a spinner, not the Stop button of PromptInputSubmit. ms-auto puts it at the end. -->
              <Button
                class="console-invocation-composer__submit ms-auto"
                aria-label="Start Agent"
                data-variant="solid"
                data-size="sm"
                data-square
                type="button"
                :disabled="!canSubmit || loading"
                :aria-busy="loading || undefined"
                @click="submit({ text: draft, files })"
              >
                <Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" />
                <Icon v-else name="i-lucide-arrow-up" data-slot="leadingIcon" />
              </Button>
            </PromptInputToolbar>
          </template>
        </PromptInput>
      </div>
      <p class="px-3 text-center text-xs text-dimmed">
        <span class="[@media(pointer:coarse)_and_(not_(any-pointer:fine))]:hidden">Enter sends · Shift+Enter adds a line · </span>Images up to {{ consoleBytes(maximumImageBytes) }}
      </p>
    </div>
  </div>
</template>
