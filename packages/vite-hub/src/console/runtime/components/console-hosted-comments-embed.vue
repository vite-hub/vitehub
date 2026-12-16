<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton } from "@vite-hub/ui";
import { computed, ref } from "vue";

import { canManageConsoleProjects, useConsoleProjects } from "../client/project-session";
import { consoleHostedCommentsPrompt } from "../client/prompts/connect";
import { grantSummary, inviteHostedCommentsGuest, readHostedCommentsAccess, revokeHostedCommentsAccess } from "../client/site-access";
import { useConsoleToast } from "../client/toast";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";

const props = defineProps<{ projectId: string }>();
const { account, pageOrigin } = useConsoleProjects();
const manage = computed(() => account.value ? canManageConsoleProjects(account.value) : false);
const toast = useConsoleToast();
const code = computed(() => `<script type="module" src="${pageOrigin}/hosted-comments.js" data-vitehub-comments="${props.projectId}"><${"/script"}>`);
const prompt = consoleHostedCommentsPrompt();
const access = ref<Awaited<ReturnType<typeof readHostedCommentsAccess>>>();
const name = ref("");
const permission = ref("write");
const days = ref("7");
const busy = ref(false);
const problem = ref("");
const inviteUrl = ref("");
const permissions = [
  { label: "Read comments", value: "read" },
  { label: "Write comments", value: "write" },
  { label: "Write and resolve", value: "resolve" },
];
const lifetimes = [{ label: "1 day", value: "1" }, { label: "7 days", value: "7" }, { label: "30 days", value: "30" }];

async function run(action?: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    await action?.();
    access.value = await readHostedCommentsAccess(props.projectId);
  }
  catch (error) {
    problem.value = error instanceof Error ? error.message : "The Console did not answer. Try again.";
  }
  finally {
    busy.value = false;
  }
}

async function invite(): Promise<void> {
  await run(async () => {
    const roles = permission.value === "resolve" ? ["comments-write", "comments-resolve"] : [`comments-${permission.value}`];
    const answer = await inviteHostedCommentsGuest(props.projectId, { name: name.value.trim(), grants: roles, expiresInDays: Number(days.value) });
    inviteUrl.value = answer.url;
    name.value = "";
  });
}

function opened(event: Event): void {
  if (event.currentTarget instanceof HTMLDetailsElement && event.currentTarget.open) void run();
}
</script>

<template>
  <div class="grid gap-5">
    <ConsoleCopyPrompt :prompt="prompt">
      <CodeBlock size="sm">
        <CodeBlockActions>
          <CodeBlockCopyButton :value="code" aria-label="Copy the Hosted Comments script" color="neutral" @error="toast.error('The browser blocked the clipboard. Select the script and copy it.')" />
        </CodeBlockActions>
        <CodeBlockContent wrap class="break-all pr-10 pointer-coarse:pr-14 text-[13px] text-highlighted">{{ code }}</CodeBlockContent>
      </CodeBlock>
    </ConsoleCopyPrompt>
    <details class="group grid gap-3" @toggle="opened">
      <summary class="inline-flex cursor-pointer list-none items-center gap-1.5 justify-self-start rounded-md text-sm font-medium text-highlighted select-none [&::-webkit-details-marker]:hidden">
        <Icon name="i-lucide-chevron-right" class="size-4 text-muted group-open:rotate-90" aria-hidden="true" />
        Guest access
      </summary>
      <p v-if="!manage" class="mt-3 text-sm text-muted">Owners and admins of the team invite and remove guests.</p>
      <form v-else class="mt-3 grid gap-3" @submit.prevent="invite">
        <div class="flex flex-wrap items-end gap-2">
          <ConsoleField label="Guest name" required>
            <ConsoleInput v-model="name" maxlength="64" required />
          </ConsoleField>
          <ConsoleField label="Permission">
            <ConsoleSelect v-model="permission" :items="permissions" />
          </ConsoleField>
          <ConsoleField label="Expires in">
            <ConsoleSelect v-model="days" :items="lifetimes" />
          </ConsoleField>
          <Button data-variant="solid" data-size="sm" type="submit" :disabled="busy || !name.trim()"><span data-slot="label">Create invite</span></Button>
        </div>
        <p v-if="problem" class="text-sm text-error" role="alert">{{ problem }}</p>
        <div v-if="inviteUrl" class="flex items-end gap-2">
          <ConsoleField class="min-w-0 flex-1" label="One-time invite link">
            <ConsoleInput class="w-full" :model-value="inviteUrl" readonly />
          </ConsoleField>
          <CodeBlockCopyButton :value="inviteUrl" aria-label="Copy invite link" color="neutral" />
        </div>
      </form>
      <ul v-if="access" class="mt-3 divide-y divide-default">
        <li v-for="item in access.invites" :key="item.id" class="flex items-center justify-between gap-2 py-2 text-sm">
          <span>{{ item.name }} · Open invite · {{ grantSummary("guest", item.grants, access.grants) }}</span>
          <Button v-if="manage" :aria-label="`Revoke the invite for ${item.name}`" data-variant="outline" data-size="xs" :disabled="busy" @click="run(() => revokeHostedCommentsAccess(projectId, 'invites', item.id))"><span data-slot="label">Revoke</span></Button>
        </li>
        <li v-for="item in access.sessions" :key="item.id" class="flex items-center justify-between gap-2 py-2 text-sm">
          <span>{{ item.person.name }} · {{ item.device }} · {{ grantSummary("guest", item.grants, access.grants) }}</span>
          <Button v-if="manage" :aria-label="`Revoke access for ${item.person.name}`" data-variant="outline" data-size="xs" :disabled="busy" @click="run(() => revokeHostedCommentsAccess(projectId, 'sessions', item.id))"><span data-slot="label">Revoke</span></Button>
        </li>
      </ul>
    </details>
  </div>
</template>
