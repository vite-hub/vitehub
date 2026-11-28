<script setup lang="ts">
import { useMediaQuery } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";

import { linkAccountProject } from "../client/project-session";
import ConsoleAccountSnippet from "./console-account-snippet.vue";

/**
 * Link an app to the active team of an `account` Console. The Console server makes the token, and the Console then
 * opens the project, which shows the variable to set on the app until the app accepts the token.
 */
const open = defineModel<boolean>("open", { required: true });
/** The app URL that the form starts with, such as the app of a `/_vitehub` link. */
const props = defineProps<{ url?: string }>();
const url = ref("");
const label = ref("");
const commentsOnly = shallowRef(false);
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
  commentsOnly.value = false;
  problem.value = undefined;
  busy.value = false;
});

async function link(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = undefined;
  try {
    await linkAccountProject(url.value, label.value, commentsOnly.value ? "site" : undefined);
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = false;
  }
}
</script>

<template>
  <UModal v-model:open="open" title="Link app" :content="{ onOpenAutoFocus: focusDialogOnTouch }" :ui="{ content: 'vitehub-account-link' }">
    <template #body>
      <form id="vitehub-account-link" class="grid gap-4" @submit.prevent="link">
        <UFormField label="App URL" name="url" :error="problem" :ui="{ error: problem ? undefined : 'mt-0' }">
          <!-- Nuxt UI renders the error without a live region, so the message announces itself here. -->
          <template #error="{ error }">
            <span role="alert">{{ error }}</span>
          </template>
          <UInput v-model="url" required type="url" inputmode="url" autocomplete="url" placeholder="https://app.example.com" class="w-full" :ui="{ base: 'pointer-coarse:h-11' }" :autofocus="!touch" />
        </UFormField>
        <UFormField label="Name" name="label" hint="Optional">
          <UInput v-model="label" :placeholder="host" class="w-full" :ui="{ base: 'pointer-coarse:h-11' }" />
        </UFormField>
        <div v-if="!commentsOnly" class="grid gap-1.5">
          <p class="text-xs text-muted">Add to your config, then deploy</p>
          <ConsoleAccountSnippet />
        </div>
        <UCheckbox v-model="commentsOnly" label="Hosted Comments only" description="Use a browser script to add page review." />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="outline" label="Cancel" class="pointer-coarse:h-11" @click="open = false" />
        <UButton type="submit" form="vitehub-account-link" :label="commentsOnly ? 'Register site' : 'Link app'" :loading="busy" class="pointer-coarse:h-11" />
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
