<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, defineAsyncComponent, inject, onMounted, ref } from "vue";

import type { DropdownMenuItem } from "@nuxt/ui";
import { consoleAccountViewsKey } from "../client/account-views";
import { canManageConsoleProjects, openConsoleProject, switchConsoleProject, useConsoleProjects } from "../client/project-session";
import { consoleProjectHost, consoleProjectName } from "../client/projects";
import { consoleProjectProblemPrompt } from "../client/prompts/problem";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleDocsButton from "./console-docs-button.vue";
import ConsoleMark from "./console-mark.vue";
import Icon from "./console-icon.vue";

// Only an `account` Console shows these, so they load with the Better Auth client. The page loads the view of its first
// paint before it mounts.
const views = inject(consoleAccountViewsKey, {});
const ConsoleAccountLink = defineAsyncComponent(() => import("./console-account-link.vue"));
const ConsoleAccountUnlink = defineAsyncComponent(() => import("./console-account-unlink.vue"));
const ConsoleAccountShell = views.shell ?? defineAsyncComponent(() => import("./console-account-shell.vue"));
const ConsoleAccountSignIn = views.signIn ?? defineAsyncComponent(() => import("./console-account-sign-in.vue"));

/**
 * What the Console shows before it opens a project: the sign-in page or the team sidebar of an `account` Console, or
 * why the project did not open. While the project answers, it draws the same shapes as the server page.
 */
const projects = useConsoleProjects();
const gate = projects.gate;
const busy = ref(false);
const unlinking = ref(false);

const current = computed(() => projects.current.value);
const problemPrompt = computed(() => gate.value.kind === "problem" ? consoleProjectProblemPrompt(gate.value.problem) : undefined);
// A signed-in person of an `account` Console sees the sidebar of the team on every page before a project opens.
// A project that is still opening stays in the sidebar when the page started there.
const accountShell = computed(() => projects.mode === "account" && Boolean(projects.account.value) && (["home", "empty", "setup", "problem"].includes(gate.value.kind) || (gate.value.kind === "opening" && projects.openingView === "shell")));
const host = computed(() => current.value ? consoleProjectHost(current.value) : "");
const others = computed(() => projects.projects.value.filter(project => project.id !== current.value?.id));
const canUnlink = computed(() => projects.mode === "account" && current.value?.id && projects.account.value && canManageConsoleProjects(projects.account.value));
const switchItems = computed<DropdownMenuItem[][]>(() => [
  others.value.map(project => ({ label: consoleProjectName(project), description: consoleProjectHost(project), onSelect: () => switchConsoleProject(project.id) })),
  [
    { icon: "i-lucide-link", label: "Link an app", onSelect: () => { projects.linkOpen.value = true; } },
    ...(canUnlink.value ? [{ color: "error" as const, icon: "i-lucide-trash-2", label: "Unlink this project", onSelect: () => { unlinking.value = true; } }] : []),
  ],
].filter(group => group.length));

/**
 * Why a `/_vitehub` link did not sign the browser in to the app: one title and one sentence, then the way back to the
 * page. Owners and admins can link an app that is no project of the team.
 */
const siteRefusal = computed(() => {
  const value = gate.value;
  if (value.kind !== "site-refused") return { title: "", text: "", host: "", back: "", link: false };
  const host = consoleProjectHost({ url: value.url });
  const team = projects.account.value?.teams.find(item => item.id === projects.account.value?.teamId)?.name ?? "your team";
  const back = `${value.url}${value.page}`;
  if (!value.linked) {
    const link = projects.account.value ? canManageConsoleProjects(projects.account.value) : false;
    return { title: `${host} is not an app of ${team}`, text: link ? "Link it once, and /_vitehub signs you in there." : "Ask an owner of the team that has this app to invite you.", host, back, link };
  }
  return { title: `${host} did not sign you in`, text: value.message ?? "Try again.", host, back, link: false };
});

async function retry(): Promise<void> {
  if (gate.value.kind === "problem" && gate.value.home) {
    projects.navigate(projects.home);
    return;
  }
  busy.value = true;
  await openConsoleProject().catch(() => undefined);
  busy.value = false;
}

// The page of an `account` Console opens its project before it renders, so a slow project is already opening.
onMounted(() => {
  if (gate.value.kind === "opening" && projects.mode !== "account") void openConsoleProject();
});
</script>

<template>
  <ConsoleAccountShell v-if="accountShell" />

  <div v-else-if="gate.kind === 'opening' || gate.kind === 'site' || (gate.kind === 'mcp-callback' && !gate.problem)" class="vitehub-console-boot">
    <div class="vitehub-sidebar">
      <div class="vitehub-sidebar__surface">
        <div class="vitehub-sidebar__top">
          <span class="vitehub-sidebar__item"><span class="vitehub-sidebar__icon"><ConsoleMark class="vitehub-console-boot__mark" /></span></span>
        </div>
      </div>
    </div>
    <div class="vitehub-console-boot__panel">
      <div class="vitehub-console-boot__header" />
      <p role="status" class="vitehub-console-opening">
        <Icon name="i-lucide-loader-circle" class="size-4 motion-safe:animate-spin" aria-hidden="true" />
        {{ gate.kind === "mcp-callback" ? "Finishing the sign-in…" : host && projects.mode !== "embedded" ? `Opening ${host}…` : "Opening Console…" }}
      </p>
    </div>
  </div>

  <main v-else class="vitehub-project-gate">
    <div class="vitehub-project-gate__body">
      <ConsoleMark class="size-6 text-highlighted!" />

      <ConsoleAccountSignIn v-if="gate.kind === 'account'" :invitation="gate.invitation" />

      <template v-else-if="gate.kind === 'site-refused'">
        <div class="grid gap-1.5" role="alert">
          <h1 class="vitehub-project-gate__title">{{ siteRefusal.title }}</h1>
          <p class="vitehub-project-gate__text">{{ siteRefusal.text }}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button v-if="siteRefusal.link" data-variant="solid" data-size="sm" @click="projects.linkOpen.value = true"><Icon name="i-lucide-link" data-slot="leadingIcon" /><span data-slot="label">Link this app</span></Button>
          <a data-slot="button" :data-variant="siteRefusal.link ? 'outline' : 'solid'" :data-color="siteRefusal.link ? 'neutral' : 'primary'" data-size="sm" :href="siteRefusal.back"><Icon name="i-lucide-arrow-left" data-slot="leadingIcon" /><span data-slot="label">{{ `Back to ${siteRefusal.host}` }}</span></a>
        </div>
      </template>

      <template v-else-if="gate.kind === 'problem'">
        <div class="grid gap-1.5" role="alert">
          <h1 class="vitehub-project-gate__title">{{ gate.problem.title }}</h1>
          <p class="vitehub-project-gate__text"><ConsoleCodeText :text="gate.problem.message" /></p>
          <p v-if="gate.problem.fix && !problemPrompt" class="vitehub-project-gate__fix"><ConsoleCodeText :text="gate.problem.fix" /></p>
        </div>
        <ConsoleCopyPrompt v-if="problemPrompt" :prompt="problemPrompt">
          <p v-if="gate.problem.fix" class="vitehub-project-gate__fix"><ConsoleCodeText :text="gate.problem.fix" /></p>
          <ConsoleDocsButton :href="gate.problem.docs" />
        </ConsoleCopyPrompt>
        <div class="flex flex-wrap gap-2">
          <Button
            data-variant="solid"
            data-color="primary"
            data-size="sm"
            :disabled="busy"
            :aria-busy="busy || undefined"
            @click="retry"
          >
            <Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" />
            <Icon v-else :name="gate.home ? 'i-lucide-arrow-left' : 'i-lucide-refresh-cw'" data-slot="leadingIcon" />
            <span data-slot="label">{{ gate.home ? 'Back to the Console' : 'Try again' }}</span>
          </Button>
          <ConsoleDocsButton v-if="!problemPrompt" :href="gate.problem.docs" variant="ghost" size="md" />
        </div>
      </template>

      <template v-else-if="gate.kind === 'mcp-callback' && gate.problem">
        <div class="grid gap-1.5" role="alert">
          <h1 class="vitehub-project-gate__title">{{ gate.problem.title }}</h1>
          <p class="vitehub-project-gate__text"><ConsoleCodeText :text="gate.problem.message" /></p>
          <p v-if="gate.problem.fix" class="vitehub-project-gate__fix"><ConsoleCodeText :text="gate.problem.fix" /></p>
        </div>
        <span class="ui-sdk inline-flex justify-self-start">
          <button type="button" data-slot="button" data-size="sm" @click="projects.navigate(projects.home)">
            <Icon name="i-lucide-arrow-left" class="size-4 shrink-0" aria-hidden="true" />
            Back to the Console
          </button>
        </span>
      </template>

      <div v-if="projects.mode !== 'embedded' && current && gate.kind !== 'empty' && gate.kind !== 'account' && gate.kind !== 'site-refused' && gate.kind !== 'mcp-callback'" class="vitehub-project-gate__host">
        <span class="min-w-0 truncate font-mono">{{ current.url }}</span>
        <UDropdownMenu :items="switchItems" :content="{ align: 'end' }" :ui="{ content: 'min-w-60', item: 'pointer-coarse:min-h-11' }">
          <Button data-variant="ghost" data-size="xs"><span data-slot="label">Switch project</span><Icon name="i-lucide-chevron-down" data-slot="trailingIcon" /></Button>
        </UDropdownMenu>
      </div>
    </div>
    <ConsoleAccountLink v-if="projects.mode === 'account'" v-model:open="projects.linkOpen.value" :url="gate.kind === 'site-refused' ? gate.url : undefined" />
    <ConsoleAccountUnlink v-if="canUnlink && current?.id" v-model:open="unlinking" :project-id="current.id" :name="consoleProjectName(current)" />
  </main>
</template>

<style>
/* The top of the form stays in place, so an error below a field moves nothing above it. */
.vitehub-project-gate {
  align-items: start;
  display: grid;
  justify-items: center;
  min-height: 100dvh;
  padding: min(18dvh, 10rem) 1.5rem 1.5rem;
}

.vitehub-project-gate__body {
  display: grid;
  gap: 1.25rem;
  width: min(24rem, 100%);
}

.vitehub-project-gate__title {
  color: var(--foreground);
  font-size: 1.125rem;
  font-weight: 600;
  line-height: 1.5rem;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

.vitehub-project-gate__text {
  color: var(--muted-foreground);
  font-size: 0.875rem;
  line-height: 1.25rem;
  overflow-wrap: anywhere;
  text-wrap: pretty;
}

.vitehub-project-gate__fix {
  color: var(--ui-text);
  font-size: 0.875rem;
  line-height: 1.25rem;
  overflow-wrap: anywhere;
  text-wrap: pretty;
}

.vitehub-project-gate__host {
  align-items: center;
  color: var(--ui-text-dimmed);
  display: flex;
  font-size: 0.75rem;
  gap: 0.75rem;
  justify-content: space-between;
  padding-top: 0.75rem;
}
</style>
