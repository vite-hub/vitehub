<script setup lang="ts">
import { computed } from "vue";

import { consoleErrorMessage } from "../client/documents";
import { consoleEmptyDocs, consoleEmptyPrompt } from "../client/prompts/empty";
import ConsoleDocumentFields from "./console-document-fields.vue";
import ConsoleDocumentSingletons from "./console-document-singletons.vue";
import ConsolePageHeader from "./console-page-header.vue";

import type { ConsoleDocumentOverview } from "../client/documents";
import type { ConsoleDocumentCollection } from "../definitions";
import ConsoleSection from "./console-section.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleAlert from "./console-alert.vue";

const props = defineProps<{
  error?: unknown;
  label: string;
  loading: boolean;
  overview?: ConsoleDocumentOverview;
  section: string;
  singletons: readonly ConsoleDocumentCollection[];
}>();

const emit = defineEmits<{ reload: [] }>();

const firstLoad = computed(() => props.loading && !props.singletons.length);
</script>

<template>
  <ConsolePageHeader :title="label" />

  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <ConsoleState
      v-if="!error && !firstLoad && !singletons.length"
      icon="i-lucide-settings-2"
      title="No singletons"
      description="A singleton is one document at a fixed path, such as site settings."
      :prompt="consoleEmptyPrompt('singletons')"
      fix="Define a `singleton()` in `server/content.ts`, such as `settings.json`, to edit it here."
      :docs="consoleEmptyDocs('singletons')"
    />
    <div v-else class="vitehub-console-page grid gap-2">
      <p class="sr-only" role="status">{{ !error && firstLoad ? 'Loading singletons…' : '' }}</p>
      <ConsoleAlert
        v-if="error"
        color="error"
        icon="i-lucide-cloud-off"
        title="Couldn't load singletons"
        :description="consoleErrorMessage(error)"
        :actions="[{ label: 'Try again', icon: 'i-lucide-refresh-cw', variant: 'outline', onClick: () => emit('reload') }]"
      />
      <div v-else-if="firstLoad" class="grid gap-px">
        <div v-for="index in 2" :key="index" data-slot="skeleton" aria-hidden="true" class="h-14" />
      </div>
      <ConsoleSection v-else title="Singletons" :count="singletons.length" description="Each is one document at a fixed path. It saves as a draft and publishes like any other document.">
        <ConsoleDocumentSingletons v-slot="{ singleton }" :singletons="singletons" :overview="overview" :section="section" aria-label="Settings">
          <span class="flex shrink-0 items-center gap-1 pr-3">
            <ConsoleDocumentFields :collection="singleton" />
            <Icon name="i-lucide-chevron-right" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
          </span>
        </ConsoleDocumentSingletons>
      </ConsoleSection>
    </div>
  </div>
</template>
