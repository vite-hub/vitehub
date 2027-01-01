<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onMounted, ref, shallowRef } from "vue";

import type { ConsoleSignInMethods } from "../client/account";
import { acceptConsoleInvitation, linkConsoleGitHub, loadConsoleSignInMethods, signInWithGitHub, signInWithPasskey, signUpWithPasskey } from "../client/account";
import { consoleHomeLink } from "../client/home-link";
import { consoleSignInReturnPath, consoleSiteLink, finishConsoleSignIn, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { consoleProjectHost } from "../client/projects";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";

const props = defineProps<{ invitation?: string }>();

const projects = useConsoleProjects();
const siteHost = computed(() => {
  const site = consoleSiteLink(new URL(consoleSignInReturnPath(), "https://console.invalid").search);
  return site ? consoleProjectHost(site) : undefined;
});
const account = computed(() => projects.account.value);
const invitedTeam = computed(() => {
  const invite = account.value?.defaultTeamInvitation;
  return invite && invite.id === props.invitation ? invite.teamName : undefined;
});
const homeLink = consoleHomeLink();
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
    if (kind === "accept") reloadConsoleAccount();
    else if (props.invitation) window.location.reload();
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
      <h1 class="vitehub-project-gate__title wrap-anywhere">Join {{ invitedTeam ?? "a team" }}</h1>
      <p v-if="account.hasEmail" class="vitehub-project-gate__text">You are signed in as {{ account.user.name }}. Accept the invitation to open the team’s apps.</p>
      <p v-else-if="methods?.github" class="vitehub-project-gate__text">Your account has no email. Connect GitHub to add the invited email and return here to accept.</p>
      <p v-else-if="methods" class="vitehub-project-gate__text">Your account has no email, and this Console has no GitHub sign-in. Sign in with an account that has the invited email, or ask the person who runs this Console for help.</p>
      <p v-else class="vitehub-project-gate__text">Your account needs the invited email to join this team.</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <Button v-if="account.hasEmail" data-variant="solid" data-size="sm" :disabled="busy === 'accept'" :aria-busy="(busy === 'accept') || undefined" @click="run('accept', () => acceptConsoleInvitation(invitation!))"><Icon v-if="busy === 'accept'" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Accept invitation</span></Button>
      <Button v-else-if="methods?.github" data-variant="solid" data-size="sm" :disabled="busy === 'github'" :aria-busy="(busy === 'github') || undefined" @click="run('github', () => linkConsoleGitHub(`${projects.pageOrigin}${invitationPath}`))"><Icon v-if="busy === 'github'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-github" data-slot="leadingIcon" /><span data-slot="label">Connect GitHub</span></Button>
      <Button data-variant="ghost" data-size="sm" @click="reloadConsoleAccount"><span data-slot="label">Not now</span></Button>
    </div>
  </template>

  <template v-else>
    <div class="grid gap-1.5">
      <h1 ref="createHeading" :tabindex="creating ? -1 : undefined" class="vitehub-project-gate__title">{{ creating ? "Create your account" : invitation ? "Sign in to join the team" : "Sign in to ViteHub Console" }}</h1>
      <p v-if="invitation" class="vitehub-project-gate__text">
        Sign in to a Console account that already has the invited email.
        <template v-if="methods?.github">You can also continue with GitHub using that email.</template>
        <template v-else-if="methods">If you do not have a matching account, ask the person who runs this Console for help.</template>
      </p>
      <p v-else-if="siteHost && !creating" class="vitehub-project-gate__text">Then you go back to {{ siteHost }}, signed in with your tools.</p>
      <p v-else-if="!creating" class="vitehub-project-gate__text">Sign in to link your app or open your team’s apps.</p>
    </div>

    <div v-if="!creating" class="grid min-h-[8.5rem] content-start gap-2" :aria-busy="!methods">
      <Button
        v-if="methods?.github"
        class="h-10 w-full justify-center"
        data-variant="solid"
        data-size="lg"
        :disabled="busy === 'github'"
        :aria-busy="(busy === 'github') || undefined"
        @click="run('github', () => signInWithGitHub(`${projects.pageOrigin}${invitationPath ?? consoleSignInReturnPath()}`))"
      >
        <Icon v-if="busy === 'github'" name="i-lucide-loader-circle" data-slot="spinner" />
        <Icon v-else name="i-lucide-github" data-slot="leadingIcon" />
        <span data-slot="label">Continue with GitHub</span>
      </Button>
      <Button
        v-if="passkeys && methods"
        class="h-10 w-full justify-center"
        :data-variant="methods?.github ? 'outline' : 'solid'"
        :data-color="methods?.github ? 'neutral' : 'primary'"
        data-size="lg"
        :disabled="busy === 'passkey'"
        :aria-busy="(busy === 'passkey') || undefined"
        @click="run('passkey', signInWithPasskey)"
      >
        <Icon v-if="busy === 'passkey'" name="i-lucide-loader-circle" data-slot="spinner" />
        <Icon v-else name="i-lucide-key-round" data-slot="leadingIcon" />
        <span data-slot="label">Sign in with a passkey</span>
      </Button>
      <button v-if="passkeys && methods && methods.passkeySignUp !== false && !invitation" ref="createLink" type="button" class="vitehub-account-sign-in__link" @click="startCreate">Create account</button>
      <p v-if="methods && !passkeys && !methods.github" class="vitehub-project-gate__text">This browser has no passkeys. Use a current browser to sign in.</p>
    </div>

    <form v-else ref="createForm" class="grid gap-2" @submit.prevent="create">
      <ConsoleField label="Name" class="mb-2">
        <ConsoleInput v-model="name" autocomplete="name" required maxlength="100" size="lg" class="w-full" input-class="h-10" />
      </ConsoleField>
      <Button class="h-10 w-full justify-center" data-variant="solid" data-size="lg" type="submit" :disabled="(!name.trim()) || (busy === 'create')" :aria-busy="(busy === 'create') || undefined"><Icon v-if="busy === 'create'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-key-round" data-slot="leadingIcon" /><span data-slot="label">Create passkey</span></Button>
      <button type="button" class="vitehub-account-sign-in__link" @click="back">Back</button>
    </form>
  </template>

  <p v-if="problem" role="alert" class="text-sm text-error">{{ problem }}</p>
  <a v-if="homeLink" :href="homeLink.href" rel="noreferrer" class="vitehub-account-sign-in__link inline-flex max-w-full items-center wrap-anywhere">{{ homeLink.label }}</a>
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
