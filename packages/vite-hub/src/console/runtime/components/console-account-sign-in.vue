<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef } from "vue";

import type { ConsoleSignInMethods } from "../client/account";
import { acceptConsoleInvitation, linkConsoleGitHub, loadConsoleSignInMethods, signInWithGitHub, signInWithPasskey, signUpWithPasskey } from "../client/account";
import { consoleSignInReturnPath, consoleSiteLink, finishConsoleSignIn, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { consoleProjectHost } from "../client/projects";
import ConsoleField from "./console-field.vue";
import ConsoleInput from "./console-input.vue";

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
const createHeading = ref<HTMLHeadingElement>();
const createForm = ref<HTMLFormElement>();

function startCreate(event: MouseEvent): void {
  creating.value = true;
  const typing = event.detail === 0 || window.matchMedia("(pointer: fine)").matches;
  void nextTick(() => (typing ? createForm.value?.querySelector("input") : createHeading.value)?.focus());
}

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
      <p v-else class="vitehub-project-gate__text">Invitations go to the email of a GitHub account, and {{ account.user.name }} signs in with a passkey only. Connect GitHub, and this page opens again to accept.</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <UButton v-if="account.hasEmail" label="Accept invitation" :loading="busy === 'accept'" @click="run('accept', () => acceptConsoleInvitation(invitation!))" />
      <UButton v-else icon="i-lucide-github" label="Connect GitHub" :loading="busy === 'github'" @click="run('github', () => linkConsoleGitHub(`${projects.pageOrigin}${invitationPath}`))" />
      <UButton color="neutral" variant="ghost" label="Not now" @click="reloadConsoleAccount" />
    </div>
  </template>

  <template v-else>
    <div class="grid gap-1.5">
      <h1 ref="createHeading" :tabindex="creating ? -1 : undefined" class="vitehub-project-gate__title">{{ creating ? "Create your account" : invitation ? "Sign in to join the team" : "Sign in to ViteHub Console" }}</h1>
      <p v-if="invitation" class="vitehub-project-gate__text">This invitation is for a GitHub account. Continue with GitHub to accept it.</p>
      <p v-else-if="siteHost && !creating" class="vitehub-project-gate__text">Then you go back to {{ siteHost }}, signed in with your tools.</p>
    </div>

    <!-- The buttons wait for the sign-in methods in a reserved space, so GitHub does not push the passkey button down. -->
    <div v-if="!creating" class="grid min-h-[8.5rem] content-start gap-2" :aria-busy="!methods">
      <UButton
        v-if="methods?.github"
        icon="i-lucide-github"
        label="Continue with GitHub"
        block
        size="lg"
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
        size="lg"
        class="h-10"
        :loading="busy === 'passkey'"
        @click="run('passkey', signInWithPasskey)"
      />
      <!-- A new passkey account has no email, so it cannot accept an invitation. Invitation pages do not offer it. -->
      <button v-if="passkeys && methods && !invitation" ref="createLink" type="button" class="vitehub-account-sign-in__link" @click="startCreate">Create account</button>
      <p v-if="methods && !passkeys && !methods.github" class="vitehub-project-gate__text">This browser has no passkeys. Use a current browser to sign in.</p>
    </div>

    <form v-else ref="createForm" class="grid gap-2" @submit.prevent="create">
      <ConsoleField label="Name" class="mb-2">
        <ConsoleInput v-model="name" autocomplete="name" required maxlength="100" size="lg" class="w-full" input-class="h-10" />
      </ConsoleField>
      <UButton type="submit" icon="i-lucide-key-round" label="Create passkey" block size="lg" class="h-10" :loading="busy === 'create'" :disabled="!name.trim()" />
      <button type="button" class="vitehub-account-sign-in__link" @click="back">Back</button>
    </form>
  </template>

  <!-- Both branches report here, so a failed invitation also says why. -->
  <p v-if="problem" role="alert" class="text-sm text-error">{{ problem }}</p>
</template>

<style>
.vitehub-account-sign-in__link {
  border-radius: 0.375rem;
  color: var(--muted-foreground);
  font-size: 0.875rem;
  justify-self: center;
  min-height: 2.5rem;
  padding-inline: 0.5rem;
  text-underline-offset: 0.2em;
}

.vitehub-account-sign-in__link:hover {
  color: var(--foreground);
  text-decoration: underline;
}
</style>
