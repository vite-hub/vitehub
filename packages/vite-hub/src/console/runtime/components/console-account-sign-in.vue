<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, onMounted, ref, shallowRef } from "vue";

import type { ConsoleSignInMethods } from "../client/account";
import { acceptConsoleInvitation, linkConsoleGitHub, loadConsoleSignInMethods, signInWithGitHub, signInWithPasskey, signUpWithPasskey } from "../client/account";
import { consoleSignInReturnPath, consoleSiteLink, finishConsoleSignIn, reloadConsoleAccount, useConsoleProjects } from "../client/project-session";
import { consoleProjectHost } from "../client/projects";
import Icon from "./console-icon.vue";

/**
 * The sign-in page of an `account` Console: GitHub, a passkey, or a new account with a passkey. On an `/invite/<id>`
 * page, a signed-in person accepts the invitation instead.
 */
const props = defineProps<{ invitation?: string }>();

const projects = useConsoleProjects();
// The app of a `/_vitehub` link, which the sign-in goes back to.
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
// The supported check is synchronous, so the passkey buttons never flash.
const passkeys = typeof window.PublicKeyCredential === "function";

onMounted(async () => {
  methods.value = await loadConsoleSignInMethods();
});

/**
 * Run a sign-in step. After it, the Console loads again: the invitation page shows Accept, an `/open` link opens its
 * page, and other pages show the projects.
 */
async function run(kind: NonNullable<typeof busy.value>, action: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = kind;
  problem.value = undefined;
  try {
    await action();
    // The browser is on its way to GitHub.
    if (kind === "github") return;
    if (props.invitation && kind !== "accept") window.location.reload();
    // A sign-in from an `/open` link opens that link again.
    else finishConsoleSignIn();
  }
  catch (error) {
    // A person who closed the browser's passkey sheet chose not to sign in. That is not an error to show.
    if (!(error instanceof DOMException && error.name === "NotAllowedError")) problem.value = error instanceof Error ? error.message : "Try again.";
    busy.value = undefined;
  }
}

// "Back" removes the form, so focus returns to the link that opened it.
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
      <p v-else class="vitehub-project-gate__text">Invitations go to the email of a GitHub account, and {{ account.user.name }} signs in with a passkey only. Connect GitHub, and this page opens again to accept.</p>
    </div>
    <div class="flex flex-wrap gap-2">
      <Button v-if="account.hasEmail" data-variant="solid" data-size="sm" :disabled="busy === 'accept'" :aria-busy="(busy === 'accept') || undefined" @click="run('accept', () => acceptConsoleInvitation(invitation!))"><Icon v-if="busy === 'accept'" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Accept invitation</span></Button>
      <Button v-else data-variant="solid" data-size="sm" :disabled="busy === 'github'" :aria-busy="(busy === 'github') || undefined" @click="run('github', () => linkConsoleGitHub(`${projects.pageOrigin}${invitationPath}`))"><Icon v-if="busy === 'github'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-github" data-slot="leadingIcon" /><span data-slot="label">Connect GitHub</span></Button>
      <Button data-variant="ghost" data-size="sm" @click="reloadConsoleAccount"><span data-slot="label">Not now</span></Button>
    </div>
  </template>

  <template v-else>
    <div class="grid gap-1.5">
      <h1 class="text-xl/7 font-semibold text-balance text-highlighted">{{ creating ? "Create your account" : invitation ? "Sign in to join the team" : "Sign in to ViteHub Console" }}</h1>
      <p v-if="invitation" class="vitehub-project-gate__text">This invitation is for a GitHub account. Continue with GitHub to accept it.</p>
      <p v-else-if="siteHost" class="vitehub-project-gate__text">Then you go back to {{ siteHost }}, signed in with your tools.</p>
      <p v-else class="vitehub-project-gate__text">Open your team's ViteHub apps from any browser.</p>
    </div>

    <!-- The buttons wait for the sign-in methods in a reserved space, so GitHub does not push the passkey button down. -->
    <div v-if="!creating" class="grid min-h-[7.75rem] content-start gap-2" :aria-busy="!methods">
      <Button
        v-if="methods?.github"
        class="h-10 w-full justify-center"
        data-variant="solid"
        data-size="sm"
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
        data-size="sm"
        :disabled="busy === 'passkey'"
        :aria-busy="(busy === 'passkey') || undefined"
        @click="run('passkey', signInWithPasskey)"
      >
        <Icon v-if="busy === 'passkey'" name="i-lucide-loader-circle" data-slot="spinner" />
        <Icon v-else name="i-lucide-key-round" data-slot="leadingIcon" />
        <span data-slot="label">Sign in with a passkey</span>
      </Button>
      <!-- A new passkey account has no email, so it cannot accept an invitation. Invitation pages do not offer it. -->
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
        <Button class="h-10" data-variant="solid" data-size="sm" type="submit" :disabled="busy === 'create'" :aria-busy="(busy === 'create') || undefined"><Icon v-if="busy === 'create'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-key-round" data-slot="leadingIcon" /><span data-slot="label">Create passkey</span></Button>
        <Button data-variant="ghost" data-size="sm" @click="back"><span data-slot="label">Back</span></Button>
      </div>
    </form>
  </template>

  <!-- Both branches report here, so a failed invitation also says why. -->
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
