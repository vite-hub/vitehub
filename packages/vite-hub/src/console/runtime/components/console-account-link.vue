<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { linkAccountProject } from "../client/project-session";
import { consoleLinkPrompt } from "../client/prompts/link";
import ConsoleAccountLinkKind from "./console-account-link-kind.vue";
import ConsoleAccountSnippet from "./console-account-snippet.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleDialog from "./console-dialog.vue";

/**
 * Link an app to the active team of an `account` Console. The Console server makes the token, and the Console then
 * opens the project, which shows the variable to set on the app until the app accepts the token.
 */
const open = defineModel<boolean>("open", { required: true });
/** The app URL that the form starts with, such as the app of a `/_vitehub` link. */
const props = defineProps<{ url?: string }>();
const url = ref("");
const label = ref("");
const kind = ref<"app" | "site">("app");
const prompt = consoleLinkPrompt();
const description = computed(() => kind.value === "app" ? "Turn on the Console in your app, then enter its URL." : "Enter the URL of the site you want to review.");
const busy = ref(false);
const problem = ref<string>();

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
  <ConsoleDialog v-model:open="open" title="Link an app" :description="description" :ui="{ content: 'sm:max-w-[440px]' }">
    <template #body>
      <form id="vitehub-account-link" class="grid gap-6" @submit.prevent="link">
        <div class="grid gap-4">
          <ConsoleAccountLinkKind v-model="kind" />
          <ConsoleCopyPrompt v-if="kind === 'app'" :prompt="prompt">
            <ConsoleAccountSnippet />
          </ConsoleCopyPrompt>
          <p v-else class="text-sm text-pretty text-muted">Hosted Comments adds page review to any site. After you register it, the Console shows the script for its pages.</p>
        </div>
        <div class="grid gap-4">
          <UFormField :label="kind === 'app' ? 'App URL' : 'Site URL'" name="url" required :error="problem" :ui="{ error: problem ? undefined : 'mt-0' }">
            <!-- Nuxt UI renders the error without a live region, so the message announces itself here. -->
            <template #error="{ error }">
              <span role="alert">{{ error }}</span>
            </template>
            <UInput v-model="url" required type="url" inputmode="url" autocomplete="url" placeholder="https://app.example.com" class="w-full" />
          </UFormField>
          <UFormField label="Name" name="label" hint="Optional">
            <UInput v-model="label" class="w-full" />
          </UFormField>
        </div>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" label="Cancel" @click="open = false" />
        <UButton type="submit" form="vitehub-account-link" :label="kind === 'site' ? 'Register site' : 'Link app'" :loading="busy" />
      </div>
    </template>
  </ConsoleDialog>
</template>
