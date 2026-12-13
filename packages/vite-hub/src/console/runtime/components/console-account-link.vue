<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { useMediaQuery } from "@vueuse/core";
import { computed, ref, watch } from "vue";

import { linkAccountProject } from "../client/project-session";
import { consoleLinkPrompt } from "../client/prompts/link";
import ConsoleAccountLinkKind from "./console-account-link-kind.vue";
import ConsoleAccountSnippet from "./console-account-snippet.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";

const open = defineModel<boolean>("open", { required: true });
const props = defineProps<{ url?: string, team?: string }>();
const url = ref("");
const label = ref("");
const kind = ref<"app" | "site">("app");
const prompt = consoleLinkPrompt();
const description = computed(() => kind.value === "app" ? "Turn on the Console, deploy your app, then paste its URL with the base path." : "Enter the URL of the site you want to review.");
const busy = ref(false);
const problem = ref<string>();
const host = computed(() => URL.parse(url.value.trim())?.host || "app.example.com");
const touch = useMediaQuery("(pointer: coarse)");

function focusDialogOnTouch(): HTMLElement | null | undefined {
  if (!touch.value) return undefined;
  return document.querySelector<HTMLElement>(".vitehub-account-link");
}

watch(open, (value) => {
  if (value) {
    url.value = props.url ?? "";
    return;
  }
  url.value = "";
  label.value = "";
  kind.value = "app";
  problem.value = undefined;
  busy.value = false;
});

async function link(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = undefined;
  try {
    await linkAccountProject(url.value, label.value, kind.value === "site" ? "site" : undefined, props.team);
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = false;
  }
}
</script>

<template>
  <ConsoleDialog v-model:open="open" title="Link app" :description="description" :initial-focus="focusDialogOnTouch" :ui="{ content: 'vitehub-account-link' }">
    <template #body>
      <form id="vitehub-account-link" class="grid gap-4" @submit.prevent="link">
        <ConsoleField :label="kind === 'app' ? 'App URL' : 'Site URL'" :error="problem">
          <template #error="{ error }">
            <span role="alert">{{ error }}</span>
          </template>
          <ConsoleInput v-model="url" required type="url" inputmode="url" autocomplete="url" placeholder="https://app.example.com" class="w-full" input-class="pointer-coarse:h-11" :autofocus="!touch" />
        </ConsoleField>
        <ConsoleField label="Name" hint="Optional">
          <ConsoleInput v-model="label" :placeholder="host" class="w-full" input-class="pointer-coarse:h-11" />
        </ConsoleField>
        <ConsoleAccountLinkKind v-model="kind" />
        <ConsoleCopyPrompt v-if="kind === 'app'" :prompt by-hand="Show config for Nuxt, Vite or Nitro">
          <ConsoleAccountSnippet />
        </ConsoleCopyPrompt>
        <p v-else class="text-sm text-pretty text-muted">Hosted Comments adds page review to any site. After you register it, the Console shows the script for its pages.</p>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button data-variant="outline" data-size="sm" class="pointer-coarse:h-11" @click="open = false"><span data-slot="label">Cancel</span></Button>
        <Button data-variant="solid" data-size="sm" type="submit" form="vitehub-account-link" :disabled="busy" :aria-busy="busy || undefined" class="pointer-coarse:h-11"><Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ kind === 'site' ? 'Register site' : 'Link app' }}</span></Button>
      </div>
    </template>
  </ConsoleDialog>
</template>

<style>
:root.dark .vitehub-account-link {
  background-color: var(--ui-bg-muted);
}

@media (prefers-color-scheme: dark) {
  :root:not(.light):not(.dark) .vitehub-account-link {
    background-color: var(--ui-bg-muted);
  }
}
</style>
