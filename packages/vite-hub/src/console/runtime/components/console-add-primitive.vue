<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from "@vite-hub/ui";
import { computed, ref, watch } from "vue";

import type { ConsoleNavigation } from "../client/sections";
import { consoleAddablePrimitives, consoleAddCommand, consoleAddPrimitiveChoice, groupConsolePrimitives } from "../client/add-primitive";
import { consoleAddPrompt } from "../client/prompts/add";
import { consoleAddPrimitiveOpen } from "../client/sidebar";
import { useConsoleToast } from "../client/toast";
import { consolePrimitives } from "../sections";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSectionIcon from "./console-section-icon.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleKbd from "./console-kbd.vue";

/**
 * Lists the primitives that the app does not use yet. A chosen primitive shows a prompt for a coding agent first, and
 * the `vitehub add` command for people who do it by hand. The Console never changes the app itself.
 */
const props = defineProps<{
  appName: string;
  navigation?: ConsoleNavigation;
}>();

const toast = useConsoleToast();
const query = ref("");
const addable = computed(() => consoleAddablePrimitives(props.navigation?.sections ?? []));
const groups = computed(() => groupConsolePrimitives(addable.value, query.value));
const chosen = computed(() => consolePrimitives.find(entry => entry.id === consoleAddPrimitiveChoice.value));
const command = computed(() => chosen.value && consoleAddCommand(chosen.value));
const prompt = computed(() => chosen.value ? consoleAddPrompt(chosen.value) : "");
const title = computed(() => chosen.value ? `Add ${chosen.value.label} to ${props.appName}` : `Add a primitive to ${props.appName}`);

watch(consoleAddPrimitiveOpen, (open) => {
  if (open) query.value = "";
});

function choose(id: string | undefined): void {
  consoleAddPrimitiveChoice.value = id;
}

/** Enter in the filter opens the first match, as in a command palette. */
function chooseFirst(): void {
  const first = groups.value[0]?.primitives[0];
  if (first) choose(first.id);
}

function copyFailed(): void {
  toast.show({ title: "The browser blocked the clipboard. Select the text and copy it." });
}
</script>

<template>
  <ConsoleDialog
    v-model:open="consoleAddPrimitiveOpen"
    :title="title"
    :description="chosen ? chosen.pitch : 'Pick one. The Console gives you a prompt for your coding agent.'"
    :ui="{ content: 'sm:max-w-[35rem]', body: chosen ? undefined : 'p-0 sm:p-0' }"
    @after:leave="choose(undefined)"
  >
    <template v-if="chosen" #title>
      <span class="flex items-center gap-2">
        <ConsoleSectionIcon :icon="chosen.icon" class="size-4.5 shrink-0" />
        {{ title }}
      </span>
    </template>

    <template #body>
      <div v-if="chosen" class="grid gap-5">
        <ConsoleCopyPrompt :prompt="prompt">
          <template v-if="command">
            <CodeBlock size="sm">
              <CodeBlockHeader>
                <CodeBlockTitle>Run in the app folder</CodeBlockTitle>
                <CodeBlockActions>
                  <CodeBlockCopyButton :value="command" aria-label="Copy command" color="neutral" @error="copyFailed" />
                </CodeBlockActions>
              </CodeBlockHeader>
              <CodeBlockContent>{{ command }}</CodeBlockContent>
            </CodeBlock>
            <p class="text-sm text-pretty text-muted">
              The CLI shows the change and asks before it writes a file. Then it installs the packages and edits the config.
              Add <code class="font-mono text-xs">--dry-run</code> to only see the change.
            </p>
          </template>
          <p v-else class="text-sm text-pretty text-muted">
            <code class="font-mono text-xs">vitehub add</code> cannot set up {{ chosen.label }}. Follow the
            <a :href="chosen.setup" target="_blank" rel="noreferrer" class="text-highlighted underline underline-offset-2">setup guide</a>.
          </p>
        </ConsoleCopyPrompt>

        <p class="text-sm text-pretty text-muted">When the app runs with the change, {{ chosen.label }} shows in the sidebar.</p>
      </div>

      <div v-else class="grid">
        <div class="px-4 pb-1 pt-4 sm:px-6">
          <ConsoleInput
            v-model="query"
            icon="i-lucide-search"
            placeholder="Filter"
            aria-label="Filter primitives"
            class="w-full"
            autofocus
            @keydown.enter.prevent="chooseFirst"
          />
          <p v-if="navigation?.scoped" class="mt-2 text-xs text-pretty text-muted">
            You can open only some sections of this app, so some of these may already be on.
          </p>
        </div>
        <div class="max-h-[min(46vh,28rem)] overflow-y-auto px-2 pb-3 sm:px-4">
          <section v-for="group in groups" :key="group.id" :aria-labelledby="`vitehub-add-primitive-${group.id}`">
            <h3 :id="`vitehub-add-primitive-${group.id}`" class="px-2 pb-1 pt-3 text-xs font-medium text-muted">{{ group.label }}</h3>
            <ul class="grid">
              <li v-for="entry in group.primitives" :key="entry.id">
                <button
                  type="button"
                  class="vitehub-add-primitive__row"
                  data-focus-inset
                  @click="choose(entry.id)"
                >
                  <ConsoleSectionIcon :icon="entry.icon" class="size-4 shrink-0 text-muted" />
                  <span class="min-w-0 flex-1">
                    <span class="font-medium text-highlighted">{{ entry.label }}</span>{{ " " }}<span class="text-muted">{{ entry.pitch }}</span>
                  </span>
                  <ConsoleKbd v-if="entry.feature" value="CLI" size="sm" title="vitehub add can set it up" />
                </button>
              </li>
            </ul>
          </section>
          <p v-if="!groups.length" class="px-2 py-8 text-center text-sm text-muted">
            {{ addable.length ? `No primitive matches “${query.trim()}”.` : `${appName} uses every primitive that the Console shows.` }}
          </p>
        </div>
      </div>
    </template>

    <template v-if="chosen" #footer>
      <div class="flex w-full items-center justify-between gap-2">
        <Button data-variant="ghost" data-size="sm" @click="choose(undefined)"><Icon name="i-lucide-arrow-left" data-slot="leadingIcon" /><span data-slot="label">Back</span></Button>
        <a data-slot="button" data-variant="outline" data-size="sm" :href="chosen.docs" target="_blank" rel="noreferrer"><span data-slot="label">Docs</span><Icon name="i-lucide-arrow-up-right" data-slot="trailingIcon" /></a>
      </div>
    </template>
  </ConsoleDialog>
</template>

<style>
.vitehub-add-primitive__row {
  align-items: flex-start;
  border-radius: var(--ui-radius);
  display: flex;
  font-size: 0.875rem;
  gap: 0.625rem;
  line-height: 1.25rem;
  padding: 0.5rem;
  text-align: start;
  width: 100%;
}

.vitehub-add-primitive__row > :first-child {
  margin-block-start: 0.125rem;
}

.vitehub-add-primitive__row:hover,
.vitehub-add-primitive__row:focus-visible {
  background: var(--ui-bg-elevated);
}
</style>
