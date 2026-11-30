<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef } from "vue";

import type { ConsoleSignInMethods } from "../client/account";
import { acceptConsoleInvitation, linkConsoleGitHub, loadConsoleSignInMethods, signInWithGitHub, signInWithPasskey, signUpWithPasskey } from "../client/account";
import { consoleSignInReturnPath, consoleSiteLink, finishConsoleSignIn, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { consoleProjectHost } from "../client/projects";

const props = defineProps<{ invitation?: string }>();

const projects = useConsoleProjects();
const siteHost = computed(() => {
  const site = consoleSiteLink(new URL(consoleSignInReturnPath(), "https://console.invalid").search);
  return site ? consoleProjectHost(site) : undefined;
});
const account = computed(() => projects.account.value);
const methods = shallowRef<ConsoleSignInMethods>();
const busy = ref<"github" | "passkey" | "create" | "accept">();
const problem = ref<string>();
const creating = ref(false);
const name = ref("");
const passkeys = typeof window.PublicKeyCredential === "function";

onMounted(async () => {
  methods.value = await loadConsoleSignInMethods();
});

async function run(kind: NonNullable<typeof busy.value>, action: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = kind;
  problem.value = undefined;
  try {
    await action();
    if (kind === "github") return;
    if (props.invitation && kind !== "accept") window.location.reload();
    else finishConsoleSignIn();
  }
  catch (error) {
    if (!(error instanceof DOMException && error.name === "NotAllowedError")) problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = undefined;
  }
}

const createLink = ref<HTMLButtonElement>();

function back(): void {
  creating.value = false;
  void nextTick(() => createLink.value?.focus());
}

function create(): void {
  void run("create", () => signUpWithPasskey(name.value));
}

const invitationPath = computed(() => props.invitation ? `/invite/${encodeURIComponent(props.invitation)}` : undefined);
</script>

<template>
  <template v-if="account && invitation">
    <div class="grid gap-1.5">
      <h1 class="vitehub-project-gate__title">Join a team</h1>
      <p v-if="account.hasEmail" class="vitehub-project-gate__text">You are signed in as {{ account.user.name }}. Accept the invitation to open the apps of its team.</p>
      <p v-else-if="methods?.github" class="vitehub-project-gate__text">Your account has no email. Connect GitHub to add the invited email and return here to accept.</p>
      <p v-else-if="methods" class="vitehub-project-gate__text">Your account has no email, and this Console has no GitHub sign-in. Sign in with an account that has the invited email, or ask the person who runs this Console for help.</p>
      <p v-else class="vitehub-project-gate__text">Your account needs the invited email to join this team.</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <UButton v-if="account.hasEmail" label="Accept invitation" :loading="busy === 'accept'" @click="run('accept', () => acceptConsoleInvitation(invitation!))" />
      <UButton v-else-if="methods?.github" icon="i-lucide-github" label="Connect GitHub" :loading="busy === 'github'" @click="run('github', () => linkConsoleGitHub(`${projects.pageOrigin}${invitationPath}`))" />
      <UButton color="neutral" variant="ghost" label="Not now" @click="reloadConsoleAccount" />
    </div>
  </template>

  <template v-else>
    <div class="grid gap-1.5">
      <h1 class="text-xl/7 font-semibold text-balance text-highlighted">{{ creating ? "Create your account" : invitation ? "Sign in to join the team" : "Sign in to ViteHub Console" }}</h1>
      <p v-if="invitation" class="vitehub-project-gate__text">
        Sign in to a Console account that already has the invited email.
        <template v-if="methods?.github">You can also continue with GitHub using that email.</template>
        <template v-else-if="methods">If you do not have a matching account, ask the person who runs this Console for help.</template>
      </p>
      <p v-else-if="siteHost" class="vitehub-project-gate__text">Then you go back to {{ siteHost }}, signed in with your tools.</p>
      <p v-else class="vitehub-project-gate__text">Open your team's ViteHub apps from any browser.</p>
    </div>

    <div v-if="!creating" class="grid min-h-[7.75rem] content-start gap-2" :aria-busy="!methods">
      <UButton
        v-if="methods?.github"
        icon="i-lucide-github"
        label="Continue with GitHub"
        block
        class="h-10"
        :loading="busy === 'github'"
        @click="run('github', () => signInWithGitHub(`${projects.pageOrigin}${invitationPath ?? consoleSignInReturnPath()}`))"
      />
      <UButton
        v-if="passkeys && methods"
        :color="methods?.github ? 'neutral' : 'primary'"
        :variant="methods?.github ? 'outline' : 'solid'"
        icon="i-lucide-key-round"
        label="Sign in with a passkey"
        block
        class="h-10"
        :loading="busy === 'passkey'"
        @click="run('passkey', signInWithPasskey)"
      />
      <p v-if="passkeys && methods && !invitation" class="mt-2 text-sm text-muted">
        New to ViteHub?
        <button ref="createLink" type="button" class="vitehub-account-sign-in__create" @click="creating = true">Create an account with a passkey</button>
      </p>
      <p v-if="methods && !passkeys && !methods.github" class="vitehub-project-gate__text">This browser has no passkeys. Use a current browser to sign in.</p>
    </div>

    <form v-else class="grid gap-3" @submit.prevent="create">
      <UFormField label="Your name" name="name" help="The Console shows it to your team.">
        <UInput v-model="name" autocomplete="name" autofocus class="w-full" />
      </UFormField>
      <div class="flex flex-wrap gap-2">
        <UButton type="submit" icon="i-lucide-key-round" label="Create passkey" class="h-10" :loading="busy === 'create'" />
        <UButton color="neutral" variant="ghost" label="Back" @click="back" />
      </div>
    </form>
  </template>

  <p v-if="problem" role="alert" class="text-[13px] text-error">{{ problem }}</p>
</template>

<style>
.vitehub-account-sign-in__create {
  border-radius: 0.125rem;
  color: var(--foreground);
  font-weight: 500;
  text-decoration: underline;
  text-decoration-color: var(--ui-border-accented);
  text-underline-offset: 0.2em;
}

.vitehub-account-sign-in__create:hover {
  text-decoration-color: currentColor;
}
</style>
