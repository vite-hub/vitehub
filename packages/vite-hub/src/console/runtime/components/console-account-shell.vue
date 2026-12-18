<script setup lang="ts">
import type { Component } from "vue";
import { Button } from "@ui-sdk/vue/button";
import { computed, defineAsyncComponent, inject, nextTick, onMounted, onScopeDispose, reactive, ref, shallowReactive, watch, watchEffect } from "vue";

import type { ConsoleAccountAppStatus, ConsoleAccountCheck, ConsoleAccountProject } from "../client/account";
import type { ConsoleAccountPage } from "../client/project-session";
import { consoleAccountViewsKey } from "../client/account-views";
import { checkConsoleAccountProject, earlyConsoleSignInState, earlyConsoleTeam } from "../client/account";
import { useConsoleApp } from "../client/app-identity";
import { browserConsoleChunkHost, createConsoleChunkRecovery, isConsoleChunkError } from "../client/chunk-recovery";
import { canManageConsoleProjects, consoleProjectDisplayName, openConsoleProject, rememberConsoleProjectName, showConsoleAccountPage, useConsoleProjects } from "../client/project-session";
import { consoleProjectProblemPrompt } from "../client/prompts/problem";
import { closeConsoleSidebarDrawer, consoleSidebarDrawer, openConsoleSearch } from "../client/sidebar";
import { useStoredData } from "@vite-hub/device/vue";
import { consoleAppCheckKey } from "../client/stored";
import ConsoleAccountHome from "./console-account-home.vue";
import ConsoleAccountMenu from "./console-account-menu.vue";
import ConsoleAppLogo from "./console-app-logo.vue";
import ConsoleAccountSetup from "./console-account-setup.vue";
import ConsoleAccountUnlink from "./console-account-unlink.vue";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleDocsButton from "./console-docs-button.vue";
import ConsoleProjectSwitcher from "./console-project-switcher.vue";
import ConsoleSidebar from "./console-sidebar.vue";
import ConsoleSidebarItem from "./console-sidebar-item.vue";
import ConsoleSidebarTrigger from "./console-sidebar-trigger.vue";
import ConsoleToaster from "./console-toaster.vue";
import Icon from "./console-icon.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import ConsoleDashboardNavbar from "./console-dashboard-navbar.vue";
import ConsoleDashboardGroup from "./console-dashboard-group.vue";

const views = inject(consoleAccountViewsKey, {});
const pageCode = {
  "team": () => import("./console-account-team.vue"),
  "team-settings": () => import("./console-account-team-settings.vue"),
  "env-values": () => import("./console-account-env.vue"),
  "mcp-client": () => import("./console-mcp-client.vue"),
  "trash": () => import("./console-account-trash.vue"),
  "settings": () => import("./console-account-settings.vue"),
};
type LazyPage = keyof typeof pageCode;
const loadedPages = shallowReactive<Partial<Record<LazyPage, Component>>>({ "team": views.team, "team-settings": views.teamSettings, "env-values": views.envValues, "mcp-client": views.mcpClient, "trash": views.trash, "settings": views.settings });
const pageCodeHost = browserConsoleChunkHost(window, path => window.location.assign(path));
const pageCodeRecovery = createConsoleChunkRecovery(pageCodeHost);
const currentPagePath = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
let active = true;
onScopeDispose(() => {
  active = false;
  pageCodeRecovery.cancel();
});
function lazyPage(target: LazyPage): Component {
  return defineAsyncComponent({
    loader: () => pageCode[target]().then((module) => {
      if (active && page.value === target) pageCodeRecovery.loaded(currentPagePath());
      return module;
    }),
    onError: (error, retry, fail) => {
      if (active && page.value === target && isConsoleChunkError(error)) pageCodeRecovery.recover(currentPagePath(), retry, fail);
      else fail();
    },
  });
}
const ConsoleAccountTeam = computed(() => loadedPages.team ?? lazyPage("team"));
const ConsoleAccountTeamSettings = computed(() => loadedPages["team-settings"] ?? lazyPage("team-settings"));
const ConsoleAccountEnv = computed(() => loadedPages["env-values"] ?? lazyPage("env-values"));
const ConsoleAccountMcpClient = computed(() => loadedPages["mcp-client"] ?? lazyPage("mcp-client"));
const ConsoleAccountTrash = computed(() => loadedPages.trash ?? lazyPage("trash"));
const ConsoleAccountSettings = computed(() => loadedPages.settings ?? lazyPage("settings"));

const projects = useConsoleProjects();
const gate = projects.gate;
const account = computed(() => projects.account.value);
const team = computed(() => account.value?.teams.find(item => item.id === account.value?.teamId));
const apps = computed<ConsoleAccountProject[]>(() => account.value?.projects ?? []);
const manage = computed(() => account.value ? canManageConsoleProjects(account.value) : false);
const status = reactive<Record<string, ConsoleAccountAppStatus>>({});
const checks = reactive<Record<string, ConsoleAccountCheck>>({});
const busy = ref(false);
const unlinking = ref(false);
const app = useConsoleApp();

const page = computed(() => {
  if (gate.value.kind === "home") return gate.value.page;
  if (gate.value.kind === "setup" || gate.value.kind === "problem" || gate.value.kind === "opening") return "app";
  return "home";
});
watch(page, pageCodeRecovery.cancel, { flush: "sync" });
watchEffect(() => {
  const target = page.value;
  if (target !== "home" && target !== "app" && loadedPages[target]) pageCodeRecovery.loaded(currentPagePath());
});
const problemPrompt = computed(() => gate.value.kind === "problem" ? consoleProjectProblemPrompt(gate.value.problem) : undefined);
const currentApp = computed(() => page.value === "app" ? projects.current.value?.id : undefined);
const title = computed(() => {
  if (page.value === "team") return "Members";
  if (page.value === "team-settings") return "Team settings";
  if (page.value === "env-values") return "Env values";
  if (page.value === "mcp-client") return "MCP client";
  if (page.value === "trash") return "Trash";
  if (page.value === "settings") return "Account settings";
  if (page.value === "home") return "Apps";
  if (gate.value.kind === "setup") return gate.value.project.publicKey === null ? appName(gate.value.project) : `Connect ${appName(gate.value.project)}`;
  return projects.current.value ? appName(projects.current.value) : "App";
});

function appName(app: { id: string, label?: string | null, url: string }): string {
  return consoleProjectDisplayName(app);
}

function pagePath(target: ConsoleAccountPage): string {
  return `${projects.home.replace(/\/+$/, "")}/${target}`;
}

function follow(event: MouseEvent, action: () => void): boolean {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return false;
  event.preventDefault();
  action();
  return true;
}

watch(() => [gate.value, title.value], () => {
  if (consoleSidebarDrawer.value) closeConsoleSidebarDrawer();
  void nextTick(() => {
    if (document.activeElement?.matches("input, textarea, select")) return;
    document.getElementById("vitehub-account-title")?.focus();
  });
});

watchEffect(() => {
  document.title = page.value === "settings" ? `${title.value} · ViteHub Console` : `${title.value} · ${team.value?.name ?? "Team"} · ViteHub Console`;
});

function preparePage(target: LazyPage): void {
  if (loadedPages[target]) return;
  void pageCode[target]().then((module) => {
    if (page.value !== target) loadedPages[target] = module.default;
  }, () => undefined);
}

function intent(target: LazyPage): void {
  if (page.value === target) return;
  if (target === "team") void earlyConsoleTeam.start();
  if (target === "settings") void earlyConsoleSignInState.start();
  preparePage(target);
}

for (const app of apps.value) {
  if (app.publicKey === null) {
    status[app.id] = "site";
    continue;
  }
  status[app.id] = "checking";
  const check = useStoredData(consoleAppCheckKey(app.id), () => checkConsoleAccountProject(app.id));
  if (check.storedAt.value && check.data.value) {
    rememberConsoleProjectName(app.id, check.data.value.name);
    checks[app.id] = check.data.value;
  }
  watch(check.status, (state) => {
    if (state === "error") status[app.id] = "unreachable";
    if (state !== "success" || !check.data.value) return;
    status[app.id] = check.data.value.status;
    rememberConsoleProjectName(app.id, check.data.value.name);
    checks[app.id] = check.data.value;
  }, { immediate: true });
}

onMounted(() => {
  const idle = window.requestIdleCallback ?? ((callback: () => void) => window.setTimeout(callback, 200));
  idle(() => {
    preparePage("team");
    preparePage("team-settings");
    preparePage("env-values");
    preparePage("mcp-client");
    preparePage("trash");
    preparePage("settings");
  });
});

async function retry(): Promise<void> {
  busy.value = true;
  await openConsoleProject().catch(() => undefined);
  busy.value = false;
}
</script>

<template>
  <ConsoleDashboardGroup class="vitehub-console vitehub-account-shell" unit="rem" storage-key="vitehub-console-account">
    <a href="#vitehub-account-main" class="vitehub-console__skip-link">Skip to content</a>
    <ConsoleSidebar :home-href="pagePath('home')" home-label="ViteHub, all apps" :search="page === 'mcp-client'" @search="openConsoleSearch" @home="follow($event, () => showConsoleAccountPage('home'))">
      <template #app>
        <ConsoleProjectSwitcher :app="page === 'app' && projects.current.value ? app : undefined" />
      </template>

      <ConsoleSidebarItem
        label="Apps"
        icon="i-lucide-layout-grid"
        :href="pagePath('home')"
        :current="page === 'home'"
        :badge="apps.length || undefined"
        badge-label="apps"
        @click="follow($event, () => showConsoleAccountPage('home'))"
      />
      <ConsoleSidebarItem
        label="Members"
        icon="i-lucide-users"
        :href="pagePath('team')"
        :current="page === 'team'"
        @pointerenter="intent('team')"
        @focus="intent('team')"
        @click="follow($event, () => showConsoleAccountPage('team'))"
      />
      <ConsoleSidebarItem
        label="Team settings"
        icon="i-lucide-settings"
        :href="pagePath('team-settings')"
        :current="page === 'team-settings'"
        @pointerenter="intent('team-settings')"
        @focus="intent('team-settings')"
        @click="follow($event, () => showConsoleAccountPage('team-settings'))"
      />
      <ConsoleSidebarItem
        label="Env values"
        icon="i-lucide-key-round"
        :href="pagePath('env-values')"
        :current="page === 'env-values'"
        @pointerenter="intent('env-values')"
        @focus="intent('env-values')"
        @click="follow($event, () => showConsoleAccountPage('env-values'))"
      />

      <ConsoleSidebarItem
        label="MCP client"
        icon="i-vitehub-mcp"
        :href="pagePath('mcp-client')"
        :current="page === 'mcp-client'"
        @pointerenter="intent('mcp-client')"
        @focus="intent('mcp-client')"
        @click="follow($event, () => showConsoleAccountPage('mcp-client'))"
      />
      <ConsoleSidebarItem
        label="Trash"
        icon="i-lucide-trash-2"
        :href="pagePath('trash')"
        :current="page === 'trash'"
        @pointerenter="intent('trash')"
        @focus="intent('trash')"
        @click="follow($event, () => showConsoleAccountPage('trash'))"
      />

      <template #footer>
        <ConsoleAccountMenu :current="page === 'settings'" />
      </template>
    </ConsoleSidebar>

    <ConsoleDashboardPanel id="console-account-page" body-class="flex flex-col flex-1 overflow-y-auto min-h-0 gap-0 sm:gap-0 p-0 sm:p-0">
      <template #header>
        <ConsoleDashboardNavbar title-tag="div">
          <template #leading>
            <ConsoleSidebarTrigger />
          </template>
          <template #title>
            <span class="flex min-w-0 items-center gap-2 text-sm">
              <template v-if="page === 'app' && projects.current.value">
                <ConsoleAppLogo :app="app" class="vitehub-account-shell__logo" />
              </template>
              <template v-else-if="page !== 'settings'">
                <span class="hidden truncate text-muted sm:inline">{{ team?.name ?? "Team" }}</span>
                <span class="hidden text-dimmed sm:inline" aria-hidden="true">/</span>
              </template>
              <h1 id="vitehub-account-title" tabindex="-1" class="truncate font-semibold text-highlighted outline-none">{{ title }}</h1>
            </span>
          </template>
          <template #right>
            <div id="vitehub-account-actions" class="flex items-center gap-1.5" />
          </template>
        </ConsoleDashboardNavbar>
      </template>
      <template #body>
        <main id="vitehub-account-main" tabindex="-1" class="outline-none" :class="page === 'mcp-client' ? 'flex min-h-0 flex-1 flex-col' : 'vitehub-console-page'">
          <ConsoleAccountHome v-if="page === 'home'" :status="status" :checks="checks" />
          <component :is="ConsoleAccountTeam" v-else-if="page === 'team'" />
          <component :is="ConsoleAccountTeamSettings" v-else-if="page === 'team-settings'" />
          <component :is="ConsoleAccountEnv" v-else-if="page === 'env-values'" />
          <component :is="ConsoleAccountMcpClient" v-else-if="page === 'mcp-client'" />
          <component :is="ConsoleAccountTrash" v-else-if="page === 'trash'" />
          <component :is="ConsoleAccountSettings" v-else-if="page === 'settings'" />
          <ConsoleAccountSetup v-else-if="gate.kind === 'setup'" :key="gate.project.id" :project="gate.project" :problem="gate.problem" @checked="(value) => { status[gate.project.id] = value; }" />
          <p v-else-if="gate.kind === 'opening'" role="status" class="flex max-w-2xl items-center gap-2 text-sm text-muted">
            <Icon name="i-lucide-loader-circle" class="size-4 motion-safe:animate-spin" aria-hidden="true" />
            Opening {{ title }}…
          </p>
          <div v-else-if="gate.kind === 'problem'" class="grid max-w-2xl gap-6">
            <header class="grid gap-1" role="alert">
              <h2 class="text-xl font-semibold text-highlighted">{{ gate.problem.title }}</h2>
              <p class="text-sm text-pretty text-muted"><ConsoleCodeText :text="gate.problem.message" /></p>
              <p v-if="gate.problem.fix && !problemPrompt" class="text-sm text-pretty text-default"><ConsoleCodeText :text="gate.problem.fix" /></p>
            </header>
            <ConsoleCopyPrompt v-if="problemPrompt" :prompt="problemPrompt">
              <p v-if="gate.problem.fix" class="text-sm text-pretty text-muted"><ConsoleCodeText :text="gate.problem.fix" /></p>
              <ConsoleDocsButton :href="gate.problem.docs" />
            </ConsoleCopyPrompt>
            <div class="flex flex-wrap gap-2">
              <Button :data-variant="problemPrompt ? 'outline' : 'solid'" :data-color="problemPrompt ? 'neutral' : 'primary'" data-size="sm" :disabled="busy" :aria-busy="busy || undefined" @click="retry"><Icon v-if="busy" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /><span data-slot="label">Try again</span></Button>
              <ConsoleDocsButton v-if="!problemPrompt" :href="gate.problem.docs" variant="ghost" size="md" />
              <Button v-if="manage && projects.current.value?.id" data-variant="ghost" data-size="sm" @click="unlinking = true"><Icon name="i-lucide-trash-2" data-slot="leadingIcon" /><span data-slot="label">{{ `Move ${appName(projects.current.value)} to Trash` }}</span></Button>
            </div>
            <ConsoleAccountUnlink v-if="manage && projects.current.value?.id" v-model:open="unlinking" :project-id="projects.current.value.id" :name="appName(projects.current.value)" />
          </div>
        </main>
      </template>
    </ConsoleDashboardPanel>

    <ConsoleToaster />
  </ConsoleDashboardGroup>
</template>

<style>
/* Icons on the pages are 1.15 times the size of their label: 16px beside 14px page text. */
.vitehub-account-shell .vitehub-account-icon {
  height: calc(0.875rem * 1.15);
  width: calc(0.875rem * 1.15);
}

.vitehub-account-shell .vitehub-account-shell__logo {
  border-radius: 0.25rem;
  font-size: 0.5625rem;
  height: 1.125rem;
  width: 1.125rem;
}

.vitehub-account-shell__dot {
  border-radius: 999px;
  flex-shrink: 0;
  height: 0.5rem;
  width: 0.5rem;
}

.vitehub-account-shell__dot[data-status="checking"] {
  box-shadow: inset 0 0 0 1px var(--muted-foreground);
}

.vitehub-account-shell__dot[data-status="connected"],
.vitehub-account-shell__dot[data-status="site"] {
  background: var(--ui-success);
}

.vitehub-account-shell__dot[data-status="setup"],
.vitehub-account-shell__dot[data-status="unconfigured"] {
  background: var(--ui-warning);
}

.vitehub-account-shell__dot[data-status="unreachable"] {
  background: var(--ui-error);
}
</style>
