<script setup lang="ts">
import { useShortcut } from "@ui-sdk/vue/shortcuts";
import { SidebarFooter } from "@vite-hub/ui";
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { ConsoleNavigation } from "../client/sections";
import type { ConsoleSectionId } from "../sections";
import { setConsoleNavigationName, useConsoleApp } from "../client/app-identity";
import { commentOnSiteUrl } from "../client/comment-on-site";
import { operationItems } from "../client/operation-view";
import { projectAppUrl } from "../client/project";
import { showConsoleAccountPage, useConsoleProjects } from "../client/project-session";
import { isConsoleSignInRequired, requestConsoleOperation } from "../client/request";
import { consoleNavigationError, loadConsoleNavigation, resolveConsoleSectionDetails, subscribeConsoleNavigation } from "../client/sections";
import { openConsoleAddPrimitive } from "../client/add-primitive";
import { consoleSiteAccessProject } from "../client/site-access";
import { closeConsoleSidebarDrawer, consoleAddPrimitiveOpen, consoleSidebarDrawer, consoleSidebarLabels, consoleSidebarOpen, openConsoleSearch } from "../client/sidebar";
import { decodeAgentRouteParam, resolveConsoleRouteName } from "../console-route";
import { consoleGoToKey, consoleOverviewShortcut, consoleSectionGroupLabels, consoleSectionPageRouteName, consoleSectionShortcut, groupConsoleSections, resolveConsoleSectionGroup } from "../sections";
import ConsoleProjectSwitcher from "./console-project-switcher.vue";
import ConsoleSectionIcon from "./console-section-icon.vue";
import ConsoleSidebar from "./console-sidebar.vue";
import ConsoleSidebarItem from "./console-sidebar-item.vue";
import ConsoleUserMenu from "./console-user-menu.vue";

const ConsoleAccountMenu = defineAsyncComponent(() => import("./console-account-menu.vue"));
const ConsoleAddPrimitive = defineAsyncComponent(() => import("./console-add-primitive.vue"));

const props = defineProps<{
  active?: ConsoleSectionId;
  sectionsBase: string;
}>();

const route = useRoute();
const router = useRouter();
watch(() => route.fullPath, closeConsoleSidebarDrawer);
const navigation = shallowRef<ConsoleNavigation>();
const addPrimitiveLoaded = ref(false);
watch(consoleAddPrimitiveOpen, (open) => { if (open) addPrimitiveLoaded.value = true; });
const navigationFailed = ref(false);
const signedOut = ref(false);
let unsubscribe: (() => void) | undefined;

const projects = useConsoleProjects();
const app = useConsoleApp();
const sections = computed(() =>
  (navigation.value?.sections ?? []).flatMap((section) => {
    const details = resolveConsoleSectionDetails(navigation.value, section);
    return details ? [{ id: section, ...details, shortcut: consoleSectionShortcut(section) }] : [];
  }),
);
const commentUrl = computed(() => navigation.value?.sections.includes("comments") ? commentOnSiteUrl(undefined, consoleSiteAccessProject()) : undefined);
const setup = computed(() => sections.value.find(section => section.id === "setup"));
const groups = computed(() => {
  const standard = [];
  const apps = [];
  const groups = [];
  for (const section of sections.value) {
    if (section.id === "setup") continue;
    const details = navigation.value?.contributions[section.id];
    const current = section.id === props.active;
    if (details?.view.kind !== "console-app") standard.push({ ...section, current });
    else if (!details.pages) apps.push({ ...section, current });
    else groups.push({
      key: `app-${section.id}`,
      label: section.label,
      items: details.pages.map(page => ({
        ...section,
        label: page.label,
        icon: page.icon,
        current: current && (page.index ? !route.meta.consolePage : route.meta.consolePage === page.id),
        routeName: page.index ? section.routeName : consoleSectionPageRouteName(section.id, page.id),
      })),
    });
  }
  if (apps.length) groups.push({ key: "apps", label: "Apps", items: apps });
  for (const items of groupConsoleSections(standard)) {
    const key = resolveConsoleSectionGroup(items[0]!.id);
    groups.push({ key, label: consoleSectionGroupLabels[key], items });
  }
  return groups;
});

const settingsOpen = computed(() => route.name === resolveConsoleRouteName(route.name, "vitehub-console-app-settings"));

async function open(routeName: string): Promise<void> {
  const name = resolveConsoleRouteName(route.name, routeName);
  const agent = decodeAgentRouteParam(route.params.agent);
  const drawer = consoleSidebarDrawer.value && consoleSidebarOpen.value;
  closeConsoleSidebarDrawer();
  if (drawer) void nextTick(() => document.getElementById("vitehub-console-content")?.focus());
  await router.push({
    name,
    ...(name === resolveConsoleRouteName(route.name, "vitehub-console-usage") && agent ? { query: { returnAgent: agent } } : {}),
  });
}

function goHome(event: MouseEvent): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  if (projects.mode === "account") showConsoleAccountPage("home");
  else void open("vitehub-console");
}

function search(): void {
  closeConsoleSidebarDrawer();
  openConsoleSearch();
}

function addPrimitive(): void {
  closeConsoleSidebarDrawer();
  openConsoleAddPrimitive();
}

const openCounts = shallowRef<Readonly<Record<string, string>>>({});
const countLimit = 100;

async function loadOpenCounts(): Promise<void> {
  const counts: Record<string, string> = {};
  await Promise.all(Object.values(navigation.value?.contributions ?? {}).map(async (section) => {
    if (section.view.kind !== "operation-view" || !navigation.value?.sections.includes(section.id)) return;
    const filter = section.view.filters?.find(item => item.id === "open");
    if (!filter) return;
    const items = operationItems(await requestConsoleOperation(section.view.operation, { ...filter.input, limit: countLimit }).catch(() => undefined));
    if (items.length) counts[section.id] = items.length >= countLimit ? `${countLimit - 1}+` : String(items.length);
  }));
  openCounts.value = counts;
}

watch(() => props.active, (active, previous) => {
  if (previous && openCounts.value[previous] !== undefined && active !== previous) void loadOpenCounts();
});

const goToDelay = 800;
let goToStartedAt: number | undefined;

const goToRoutes = computed(() => {
  const routes: Record<string, string> = { [consoleOverviewShortcut[1]]: "vitehub-console" };
  for (const section of sections.value) {
    if (section.shortcut) routes[section.shortcut[1]] = section.routeName;
  }
  return routes;
});

function goToPending(): boolean {
  return goToStartedAt !== undefined && performance.now() - goToStartedAt <= goToDelay;
}

useShortcut(consoleGoToKey, (event) => { goToStartedAt = event.timeStamp });
useShortcut(() => Object.keys(goToRoutes.value).join(" "), (event) => {
  void open(goToRoutes.value[event.key.toLowerCase()]!);
}, { when: goToPending });

function endGoTo(event: KeyboardEvent): void {
  if (!event.repeat && event.timeStamp !== goToStartedAt) cancelGoTo();
}

function cancelGoTo(): void {
  goToStartedAt = undefined;
}

async function loadNavigation(): Promise<void> {
  navigationFailed.value = false;
  const result = await loadConsoleNavigation(props.sectionsBase);
  if (result) {
    showNavigation(result);
    return;
  }
  navigationFailed.value = true;
  signedOut.value = isConsoleSignInRequired(consoleNavigationError(props.sectionsBase));
}

function showNavigation(result: ConsoleNavigation): void {
  navigation.value = result;
  setConsoleNavigationName(result.projectName);
  navigationFailed.value = false;
  signedOut.value = false;
  void loadOpenCounts();
}

onMounted(() => {
  window.addEventListener("keydown", endGoTo);
  window.addEventListener("focusin", cancelGoTo);
  window.addEventListener("blur", cancelGoTo);
  unsubscribe = subscribeConsoleNavigation(props.sectionsBase, showNavigation);
  void loadNavigation();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", endGoTo);
  window.removeEventListener("focusin", cancelGoTo);
  window.removeEventListener("blur", cancelGoTo);
  unsubscribe?.();
});
</script>

<template>
  <ConsoleSidebar :home-href="projects.home" :home-label="projects.mode === 'account' ? 'ViteHub, all apps' : `${app.name} overview`" @home="goHome" @search="search">
    <template #app>
      <ConsoleProjectSwitcher :app="app" />
    </template>

    <ConsoleSidebarItem label="Overview" icon="i-lucide-gauge" :current="!active && !settingsOpen" :shortcut="consoleOverviewShortcut" @click="open('vitehub-console')" />
    <ConsoleSidebarItem label="Settings" icon="i-lucide-settings" :current="settingsOpen" @click="open('vitehub-console-app-settings')" />
    <ConsoleSidebarItem v-if="setup" :label="setup.label" :current="active === 'setup'" :shortcut="setup.shortcut" @click="open(setup.routeName)">
      <template #icon><ConsoleSectionIcon :icon="setup.icon" /></template>
    </ConsoleSidebarItem>

    <p class="sr-only" role="status">{{ !navigation && !navigationFailed ? 'Loading primitive links…' : '' }}</p>
    <template v-if="!navigation && !navigationFailed">
      <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="mx-[0.5625rem] my-2 size-[1.125rem] shrink-0 rounded-sm" />
    </template>
    <ConsoleSidebarItem v-if="navigationFailed && !navigation && !signedOut" label="Retry loading primitives" icon="i-lucide-refresh-cw" @click="loadNavigation" />

    <div v-for="group in groups" :key="group.key" class="vitehub-sidebar__group" role="group" :aria-label="group.label">
      <div class="vitehub-sidebar__group-label" aria-hidden="true">{{ group.label }}</div>
      <ConsoleSidebarItem
        v-for="section in group.items"
        :key="section.routeName"
        :label="section.label"
        :current="section.current"
        :shortcut="section.shortcut"
        :badge="openCounts[section.id]"
        badge-label="open"
        @click="open(section.routeName)"
      >
        <template #icon><ConsoleSectionIcon :icon="section.icon" /></template>
      </ConsoleSidebarItem>
    </div>

    <ConsoleAddPrimitive v-if="addPrimitiveLoaded" :app-name="app.name" :navigation="navigation" />

    <template #footer>
      <SidebarFooter class="p-0" :stacked="!consoleSidebarLabels">
        <template #actions>
          <ConsoleAccountMenu v-if="projects.mode === 'account'" icon-only />
          <ConsoleUserMenu v-else />
          <ConsoleSidebarItem v-if="projects.current.value" icon-only label="Visit site" icon="i-lucide-external-link" :href="projectAppUrl('/')" target="_blank" rel="noreferrer" />
          <ConsoleSidebarItem v-if="commentUrl" icon-only label="Comment on site" icon="i-lucide-message-square-plus" :href="commentUrl" target="_blank" rel="noopener" />
        </template>
        <template v-if="navigation" #trailing>
          <ConsoleSidebarItem icon-only label="Add primitive" icon="i-lucide-plus" class="vitehub-sidebar__add" aria-haspopup="dialog" @click="addPrimitive" />
        </template>
      </SidebarFooter>
    </template>
  </ConsoleSidebar>
</template>
