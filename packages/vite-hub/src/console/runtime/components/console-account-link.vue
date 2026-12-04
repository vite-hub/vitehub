<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { useMediaQuery } from "@vueuse/core";
import { computed, ref, watch } from "vue";

import { linkAccountProject } from "../client/project-session";
import { consoleLinkPrompt } from "../client/prompts/link";
import ConsoleAccountLinkKind from "./console-account-link-kind.vue";
import ConsoleAccountSnippet from "./console-account-snippet.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import Icon from "./console-icon.vue";

const open = defineModel<boolean>("open", { required: true });
const props = defineProps<{ url?: string }>();
const url = ref("");
const label = ref("");
const kind = ref<"app" | "site">("app");
const prompt = consoleLinkPrompt();
const description = computed(() => kind.value === "app" ? "Turn on the Console in your app, then enter its URL." : "Enter the URL of the site you want to review.");
const busy = ref(false);
const problem = ref<string>();
const host = computed(() => URL.parse(url.value.trim())?.host || "app.example.com");
const touch = useMediaQuery("(pointer: coarse)");

function focusDialogOnTouch(event: Event): void {
  if (!touch.value || !(event.target instanceof HTMLElement)) return;
  event.preventDefault();
  event.target.focus();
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
    await linkAccountProject(url.value, label.value, kind.value === "site" ? "site" : undefined);
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" title="Link app" :description="description" :content="{ onOpenAutoFocus: focusDialogOnTouch }" :ui="{ content: 'vitehub-account-link' }">
    <template #body>
      <form id="vitehub-account-link" class="grid gap-4" @submit.prevent="link">
        <UFormField :label="kind === 'app' ? 'App URL' : 'Site URL'" name="url" :error="problem" :ui="{ error: problem ? undefined : 'mt-0' }">
          <!-- Nuxt UI renders the error without a live region, so the message announces itself here. -->
          <template #error="{ error }">
            <span role="alert">{{ error }}</span>
          </template>
          <UInput v-model="url" required type="url" inputmode="url" autocomplete="url" placeholder="https://app.example.com" class="w-full" :ui="{ base: 'pointer-coarse:h-11' }" :autofocus="!touch" />
        </UFormField>
        <UFormField label="Name" name="label" hint="Optional">
          <UInput v-model="label" :placeholder="host" class="w-full" :ui="{ base: 'pointer-coarse:h-11' }" />
        </UFormField>
        <ConsoleAccountLinkKind v-model="kind" />
        <ConsoleCopyPrompt v-if="kind === 'app'" :prompt="prompt">
          <ConsoleAccountSnippet />
        </ConsoleCopyPrompt>
        <p v-else class="text-sm text-pretty text-muted">Hosted Comments adds page review to any site. After you register it, the Console shows the script for its pages.</p>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <Button class="pointer-coarse:h-11" data-variant="outline" data-size="sm" @click="open = false"><span data-slot="label">Cancel</span></Button>
        <Button class="pointer-coarse:h-11" form="vitehub-account-link" data-variant="solid" data-size="sm" type="submit" :disabled="busy" :aria-busy="busy || undefined"><Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">{{ kind === 'site' ? 'Register site' : 'Link app' }}</span></Button>
      </div>
    </template>
  </UModal>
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
