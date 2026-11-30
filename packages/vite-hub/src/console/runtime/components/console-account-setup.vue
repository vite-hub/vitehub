<script setup lang="ts">
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from "@vite-hub/ui";
import { computed, ref } from "vue";

import type { ConsoleAccountAppStatus, ConsoleAccountProject } from "../client/account";
import { checkConsoleAccountProject } from "../client/account";
import type { ConsoleProjectProblem } from "../client/project-link";
import { canManageConsoleProjects, openAccountProject, useConsoleProjects } from "../client/project-session";
import { consoleProjectHost } from "../client/projects";
import { consoleKeyPrompt, consoleLinkDocs } from "../client/prompts/connect";
import { consoleProjectProblemPrompt } from "../client/prompts/problem";
import { hostedCommentsInstallInstructions } from "../client/site-access";
import { useConsoleToast } from "../client/toast";
import ConsoleAccountUnlink from "./console-account-unlink.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleDocsButton from "./console-docs-button.vue";
import ConsoleHostedCommentsEmbed from "./console-hosted-comments-embed.vue";

const props = defineProps<{ project: ConsoleAccountProject; problem?: ConsoleProjectProblem }>();
const emit = defineEmits<{ checked: [status: ConsoleAccountAppStatus] }>();

const toast = useConsoleToast();
const busy = ref(false);
const result = ref<string>();
const unlinking = ref(false);
const projects = useConsoleProjects();
const manage = computed(() => projects.account.value ? canManageConsoleProjects(projects.account.value) : false);
const host = computed(() => consoleProjectHost(props.project));
const name = computed(() => props.project.label || host.value);
const line = computed(() => `${props.project.keyVariable}=${props.project.publicKey}`);
const origin = computed(() => new URL(props.project.url).origin);
const prompt = computed(() => (props.problem && consoleProjectProblemPrompt(props.problem, props.project.keyVariable)) || consoleKeyPrompt(props.project.keyVariable));

async function check(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date());
  try {
    const answer = await checkConsoleAccountProject(props.project.id);
    emit("checked", answer.status);
    if (answer.status === "connected") {
      openAccountProject(props.project.id);
      return;
    }
    if (answer.status === "setup") result.value = `Checked at ${time}. ${host.value} does not accept the signature yet. Set this variable, redeploy, and check again.`;
    else if (answer.status === "unreachable") result.value = `Checked at ${time}. The Console could not reach ${host.value}. Check the URL and that the app is deployed.`;
    else if (answer.code >= 500) result.value = `Checked at ${time}. ${host.value} returned a server error. Check its logs and try again.`;
    else result.value = `Checked at ${time}. ${host.value} is not set up for the Console yet. Add console: true, redeploy, and check again.`;
  }
  catch {
    result.value = `Checked at ${time}. The Console did not answer. Check your connection and try again.`;
  }
  busy.value = false;
}
</script>

<template>
  <div v-if="project.publicKey === null" class="grid max-w-2xl gap-6">
    <div class="grid gap-3">
      <p class="text-sm text-pretty text-muted">{{ hostedCommentsInstallInstructions }}</p>
      <ConsoleHostedCommentsEmbed :project-id="project.id" />
    </div>
    <div class="flex flex-wrap gap-2">
      <UButton icon="i-lucide-external-link" label="Open site" :to="`${project.url}?vitehub`" target="_blank" rel="noopener" />
      <UButton v-if="manage" color="neutral" variant="ghost" icon="i-lucide-unlink" :label="`Unlink ${name}`" @click="unlinking = true" />
    </div>
  </div>
  <div v-else class="grid max-w-2xl gap-6">
    <ConsoleCopyPrompt :prompt="prompt">
      <p class="text-sm text-pretty text-muted">
        <template v-if="!problem || problem.kind === 'missing'">
          Set <code>console: true</code> in the app's ViteHub config only if the Console is off. Keep existing Console options, including <code>authorize</code>.
        </template>
        Set this environment variable on the app's host.
      </p>
      <p class="text-sm text-pretty text-muted">
        On Node, the public origin must be <code>{{ origin }}</code>. Keep a matching <code>publicUrl</code> or <code>VITEHUB_PUBLIC_URL</code> setting.
        If neither matches, set <code>publicUrl</code> in the ViteHub config to this origin. Restart or redeploy the app and check the connection.
      </p>

      <CodeBlock size="sm">
        <CodeBlockHeader>
          <CodeBlockTitle>Environment variable</CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton
              :value="line"
              aria-label="Copy the variable"
              color="neutral"
              @error="toast.show({ title: 'The browser blocked the clipboard. Select the line and copy it.' })"
            />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent wrap class="break-all text-[13px] text-highlighted">{{ line }}</CodeBlockContent>
      </CodeBlock>
      <ConsoleDocsButton :href="problem?.docs ?? consoleLinkDocs" />
    </ConsoleCopyPrompt>

    <div class="grid gap-2">
      <div class="flex flex-wrap gap-2">
        <UButton icon="i-lucide-refresh-cw" label="Check connection" :loading="busy" @click="check" />
        <UButton v-if="manage" color="neutral" variant="ghost" icon="i-lucide-unlink" :label="`Unlink ${name}`" @click="unlinking = true" />
      </div>
      <p role="status" class="text-[13px] leading-5 text-muted">{{ result }}</p>
    </div>
  </div>
  <ConsoleAccountUnlink v-if="manage" v-model:open="unlinking" :project-id="project.id" :name="name" />
</template>
