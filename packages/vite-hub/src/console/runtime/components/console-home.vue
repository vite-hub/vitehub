<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Status, type StatusTone } from "@vite-hub/ui";
import { useCollection } from "vite-hub/source/client";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { AgentInvocationStatus } from "./invocation";
import type { ConsoleSectionId } from "../sections";
import { encodeAgentRouteParam, resolveConsoleRouteName } from "../console-route";
import type { ConsoleNavigation } from "../client/sections";
import { consoleSectionDetails, groupConsoleSections, isConsoleToolSection } from "../sections";
import { consoleAddablePrimitives, openConsoleAddPrimitive } from "../client/add-primitive";
import { isConsoleSignInRequired, isRetryableConsoleRequestError, requestConsole } from "../client/request";
import { consoleNavigationError, loadConsoleNavigation, resolveConsoleSectionDetails } from "../client/sections";
import { recentTimestamp } from "../client/format";
import { accountAppStatusLabels } from "../client/account";
import { useConsoleApp } from "../client/app-identity";
import { consoleAuthorAvatarUrl, consoleCompareUrl } from "../client/project-link";
import { projectAppUrl } from "../client/project";
import { useConsoleProjects } from "../client/project-session";
import ConsoleAppLogo from "./console-app-logo.vue";
import ConsoleBadge from "./console-badge.vue";
import ConsoleMark from "./console-mark.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleSectionIcon from "./console-section-icon.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import { consoleClientErrorDiagnostics } from "../../../console-client-diagnostics";
import { hasActiveConsoleInvocations, resolveConsoleInvocationListPollInterval } from "./console-polling";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

const props = defineProps<{
  agentsBase: string;
  definitionsBase: string;
  kvBase: string;
  searchBase: string;
  sectionsBase: string;
}>();
const route = useRoute();
const router = useRouter();
const sections = ref<ConsoleSectionId[]>([]);
const installedNavigation = shallowRef<ConsoleNavigation>();
const loading = ref(true);
const error = ref<unknown>();
const sessionsLoadedAt = ref(Date.now());
let request = 0;

const sessionStatusLabels: Readonly<Record<AgentInvocationStatus, string>> = {
  cancelled: "Cancelled",
  completed: "Done",
  failed: "Failed",
  pending: "Queued",
  running: "Working",
};
const sessionStatusTones: Readonly<Record<AgentInvocationStatus, StatusTone>> = {
  cancelled: "neutral",
  completed: "success",
  failed: "error",
  pending: "warning",
  running: "info",
};

const recentSessions = useCollection("vitehub-console-search", {
  immediate: false,
  limit: 20,
  request: async (_endpoint, options) => await requestConsole(props.searchBase, options),
});

const projects = useConsoleProjects();
const app = useConsoleApp();
const availableSections = computed(() =>
  sections.value.flatMap((section) => {
    const details = resolveConsoleSectionDetails(installedNavigation.value, section);
    return details ? [{ id: section, ...details }] : [];
  }),
);
const primitiveRows = computed(() =>
  groupConsoleSections(availableSections.value.filter(section => !isConsoleToolSection(section.id))).flat().map((section) => {
    const metric = section.id === "comments" && projects.info.value?.comments
      ? `${projects.info.value.comments.open} open`
      : undefined;
    return { ...section, metric };
  }),
);
const skeletonRows = computed(() => projects.info.value?.navigation?.sections.length || projects.info.value?.sections.length || 6);
const agentsEnabled = computed(() => loading.value ? Boolean(projects.info.value?.sections.includes("agents")) : sections.value.includes("agents"));
const sessionsLoaded = ref(false);
const sessionCountsCurrent = ref(false);
const activityLoading = computed(() => loading.value || (recentSessions.pending.value && !sessionsLoaded.value));
const activityShown = computed(() => agentsEnabled.value && (activityLoading.value || sessionItems.value.length > 0 || Boolean(recentSessions.error.value)));
const local = import.meta.env.MODE === "console-local";
const build = computed(() => projects.info.value?.build);
const compareUrl = computed(() => consoleCompareUrl(build.value));
const authorAvatar = computed(() => build.value?.commit?.login && consoleAuthorAvatarUrl(build.value.commit.login));
const failedAvatar = ref<string>();
const sessionItems = computed(() =>
  recentSessions.items.value.slice(0, 8).map((item) => ({
    agentName: item.agentName,
    context: item.excerpt || item.context,
    tone: Object.hasOwn(sessionStatusTones, item.status) ? sessionStatusTones[item.status] : "neutral",
    id: item.id,
    status: Object.hasOwn(sessionStatusLabels, item.status) ? sessionStatusLabels[item.status] : item.status,
    time: recentTimestamp(item.updatedAt, sessionsLoadedAt.value),
  })),
);
const addablePrimitives = computed(() => consoleAddablePrimitives(sections.value));
const sessionCounts = computed(() => {
  const statuses = recentSessions.items.value.map(item => item.status);
  return { failed: statuses.filter(status => status === "failed").length, running: statuses.filter(status => status === "running").length };
});
function sectionLink(id: ConsoleSectionId): { name: string } | undefined {
  const section = availableSections.value.find(item => item.id === id);
  return section ? { name: resolveConsoleRouteName(route.name, section.routeName) } : undefined;
}
const kpis = computed(() => {
  const items: { id: string; label: string; value: string | number; hint?: string; tone?: "error"; to?: { name: string } }[] = [
    { id: "primitives", label: "Primitives", value: primitiveRows.value.length, hint: "with a Console page" },
  ];
  const comments = projects.info.value?.comments;
  if (comments) items.push({ id: "comments", label: "Open comments", value: comments.open, to: sectionLink("comments") });
  if (agentsEnabled.value && sessionCountsCurrent.value) {
    const agents = sectionLink("agents");
    const hint = `of the last ${recentSessions.items.value.length}`;
    items.push(
      { id: "running", label: "Sessions running", value: sessionCounts.value.running, hint, to: agents },
      { id: "failed", label: "Sessions failed", value: sessionCounts.value.failed, hint, tone: sessionCounts.value.failed ? "error" : undefined, to: agents },
    );
  }
  if (build.value) items.push({ id: "deployed", label: "Last deploy", value: build.value.time, hint: build.value.commit?.branch });
  return items;
});

const pageVisible = ref(false);
watchEffect((onCleanup) => {
  if (!pageVisible.value || loading.value || !agentsEnabled.value || recentSessions.pending.value) return;
  const failure = recentSessions.error.value;
  const interval = resolveConsoleInvocationListPollInterval({
    enabled: true,
    error: failure,
    hasActiveInvocations: hasActiveConsoleInvocations(recentSessions.items.value, []),
    retryableError: Boolean(failure) && isRetryableConsoleRequestError(failure),
  });
  if (!interval) return;
  const timer = setTimeout(loadRecentSessions, interval);
  onCleanup(() => clearTimeout(timer));
});

async function loadRecentSessions(): Promise<void> {
  sessionsLoadedAt.value = Date.now();
  const page = await recentSessions.refresh();
  if (page) sessionsLoaded.value = true;
  if (page || recentSessions.error.value) sessionCountsCurrent.value = Boolean(page);
}

const signedOut = computed(() => !loading.value && !availableSections.value.length && isConsoleSignInRequired(error.value));
const checking = ref(false);
const stillSignedOut = ref(false);

async function loadSections(quiet = false): Promise<void> {
  const currentRequest = ++request;
  if (!quiet) loading.value = true;
  try {
    const navigation = await loadConsoleNavigation(props.sectionsBase);
    if (!navigation) throw consoleNavigationError(props.sectionsBase) ?? consoleClientErrorDiagnostics.VITE_HUB_R0101({ message: "The console could not load its configuration." });
    if (request !== currentRequest) return;
    installedNavigation.value = navigation;
    sections.value = [...new Set(navigation.sections)];
    error.value = undefined;
    if (sections.value.includes("agents")) void loadRecentSessions();
  } catch (requestError) {
    if (request === currentRequest) error.value = requestError;
  } finally {
    if (request === currentRequest) loading.value = false;
  }
}

async function checkSession(asked: boolean): Promise<void> {
  if (checking.value) return;
  checking.value = true;
  if (asked) stillSignedOut.value = false;
  try {
    await loadSections(true);
  } finally {
    checking.value = false;
  }
  if (asked) stillSignedOut.value = signedOut.value;
  checkIfReturned();
}

let returnedDuringRequest = false;
function checkOnReturn(): void {
  pageVisible.value = document.visibilityState === "visible";
  if (!pageVisible.value) return;
  if (loading.value || checking.value) returnedDuringRequest = true;
  else if (signedOut.value) void checkSession(false);
  else if (agentsEnabled.value && !recentSessions.pending.value) void loadRecentSessions();
}

function checkIfReturned(): void {
  if (!returnedDuringRequest) return;
  returnedDuringRequest = false;
  if (signedOut.value) void checkSession(false);
}

async function openSection(routeName: string): Promise<void> {
  await router.push({ name: resolveConsoleRouteName(route.name, routeName) });
}

async function openSession(agentName: string, invocation: string): Promise<void> {
  await router.push({
    name: resolveConsoleRouteName(route.name, "vitehub-console-invocation"),
    params: { agent: encodeAgentRouteParam(agentName), invocation },
  });
}

onMounted(() => {
  pageVisible.value = document.visibilityState === "visible";
  void loadSections().then(checkIfReturned);
  document.addEventListener("visibilitychange", checkOnReturn);
  window.addEventListener("focus", checkOnReturn);
});
onBeforeUnmount(() => {
  request++;
  document.removeEventListener("visibilitychange", checkOnReturn);
  window.removeEventListener("focus", checkOnReturn);
});
</script>

<template>

    <ConsoleSearch
      :agents-base="agentsBase"
      :definitions-base="definitionsBase"
      :kv-base="kvBase"
      :search-base="searchBase"
      :sections-base="sectionsBase"
    />

    <ConsoleDashboardPanel id="console-home">
      <template #body>
        <main
          v-if="signedOut"
          class="flex flex-1 flex-col items-center justify-center px-6 pb-24 pt-12 text-center"
          aria-labelledby="console-home-signed-out"
        >
          <span class="vitehub-console__overview-mark grid size-10 place-items-center rounded-full border border-default" aria-hidden="true">
            <ConsoleMark class="size-4.5" />
          </span>
          <h1 id="console-home-signed-out" class="mt-4 text-base font-semibold text-balance text-highlighted">The app refused this Console</h1>
          <p class="mt-1.5 max-w-sm text-sm text-pretty text-muted">
            The app does not accept the signature of this Console. Set the key of the link on the app, then check again.
          </p>
          <Button
            class="mt-5"
            data-variant="outline"
            data-size="sm"
            :disabled="checking"
            :aria-busy="checking || undefined"
            @click="checkSession(true)"
          >
            <Icon v-if="checking" name="i-lucide-loader-circle" data-slot="spinner" />
            <Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" />
            <span data-slot="label">Check again</span>
          </Button>
          <p class="mt-3 min-h-5 text-xs text-muted" role="status">{{ stillSignedOut ? "The app still refuses this Console." : "" }}</p>
        </main>
        <main v-else-if="!loading && error && !availableSections.length" class="vitehub-overview">
          <h1 class="sr-only">{{ app.name }}</h1>
          <ConsoleState
            icon="i-lucide-cloud-off"
            title="Could not load sections"
            :error
            :retry="loadSections"
          />
        </main>
        <main v-else class="vitehub-overview vitehub-overview--dashboard">
          <header class="vitehub-overview__header">
            <ConsoleAppLogo :app class="size-10! shrink-0 rounded-lg! text-lg!" />
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <h1 class="truncate text-xl font-semibold tracking-tight text-highlighted" :title="app.name">{{ app.name }}</h1>
                <ConsoleBadge v-if="local" class="shrink-0" size="sm" label="Local" />
              </div>
              <div class="flex flex-wrap items-center gap-x-3 text-sm text-muted">
                <a v-if="app.host && app.host !== app.name" :href="projectAppUrl('/')" target="_blank" rel="noreferrer" class="inline-flex min-w-0 items-center hover:underline"><span class="truncate">{{ app.host }}</span></a>
                <span v-if="!loading" class="inline-flex shrink-0 items-center gap-1.5">
                  <Status :tone="error ? 'warning' : 'success'" />{{ accountAppStatusLabels[error ? "unreachable" : "connected"] }}
                </span>
                <span v-if="!loading && !build && projects.info.value?.vitehub" class="shrink-0">ViteHub {{ projects.info.value.vitehub }}</span>
              </div>
            </div>
          </header>

          <ul v-if="loading" class="vitehub-overview__kpis" aria-hidden="true">
            <li v-for="index in 4" :key="index" data-slot="skeleton" class="h-18 rounded-lg" />
          </ul>
          <ul v-else-if="kpis.length" class="vitehub-overview__kpis" aria-label="Summary">
            <li v-for="kpi in kpis" :key="kpi.id" class="vitehub-overview__kpi">
              <component :is="kpi.to ? 'RouterLink' : 'div'" :to="kpi.to" class="vitehub-overview__kpi-body" :data-tone="kpi.tone" :data-focus-inset="kpi.to ? '' : undefined">
                <span class="text-xs text-muted">{{ kpi.label }}</span>
                <span class="vitehub-overview__kpi-value">
                  <ConsoleRelativeTime v-if="kpi.id === 'deployed' && build" :value="build.time" />
                  <template v-else>{{ kpi.value }}</template>
                </span>
                <span v-if="kpi.hint" class="truncate text-xs text-muted">{{ kpi.hint }}</span>
              </component>
            </li>
          </ul>

          <div class="vitehub-overview__grid">
            <section class="vitehub-overview__widget" aria-labelledby="console-home-primitives">
              <header class="vitehub-overview__widget-header">
                <h2 id="console-home-primitives" class="text-sm font-semibold text-highlighted">Primitives</h2>
                <Button v-if="!loading && addablePrimitives.length" class="ms-auto" data-variant="outline" data-size="xs" @click="openConsoleAddPrimitive()">
                  <Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add primitive</span>
                </Button>
              </header>
              <div v-if="loading" class="vitehub-overview__tiles" aria-hidden="true">
                <div v-for="index in skeletonRows" :key="index" data-slot="skeleton" class="h-17 rounded-lg" />
              </div>
              <div v-else-if="!primitiveRows.length" class="grid justify-items-start gap-1 p-4">
                <h3 class="text-sm font-medium text-highlighted">Add your first primitive</h3>
                <p class="max-w-md text-sm text-pretty text-muted">No primitive in this app has a Console page yet.</p>
                <Button class="mt-3" data-variant="solid" data-size="sm" @click="openConsoleAddPrimitive()"><Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add primitive</span></Button>
              </div>
              <ul v-else aria-label="Primitives" class="vitehub-overview__tiles">
                <li v-for="section in primitiveRows" :key="section.id" class="min-w-0">
                  <RouterLink :to="{ name: resolveConsoleRouteName(route.name, section.routeName) }" class="vitehub-overview__tile" data-focus-inset>
                    <ConsoleSectionIcon :icon="section.icon" :letter="section.letter" class="vitehub-console__overview-icon" />
                    <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ section.label }}</span>
                    <span v-if="section.metric" class="shrink-0 text-xs tabular-nums text-muted">{{ section.metric }}</span>
                  </RouterLink>
                </li>
              </ul>
            </section>

            <div v-if="activityShown || build" class="vitehub-overview__side">
              <section v-if="activityShown" class="vitehub-overview__widget lg:flex-1" aria-labelledby="console-home-activity">
                <header class="vitehub-overview__widget-header">
                  <h2 id="console-home-activity" class="text-sm font-semibold text-highlighted">Recent activity</h2>
                  <Button v-if="sessionItems.length" class="ms-auto" data-variant="ghost" data-size="xs" @click="openSection(consoleSectionDetails.agents.routeName)"><span data-slot="label">View all</span></Button>
                </header>
                <ul class="vitehub-overview__activity">
                  <li v-if="activityLoading" class="grid gap-2 px-2 py-1.5" aria-hidden="true">
                    <div v-for="index in 3" :key="index" data-slot="skeleton" aria-hidden="true" class="h-7" />
                  </li>
                  <template v-else>
                    <li v-if="recentSessions.error.value" class="vitehub-console__overview-row">
                      <Icon name="i-lucide-cloud-off" class="vitehub-console__overview-icon" />
                      <span class="vitehub-console__overview-description">Could not load recent sessions.</span>
                      <Button class="ms-auto" data-variant="outline" data-size="xs" @click="loadRecentSessions"><span data-slot="label">Try again</span></Button>
                    </li>
                    <li v-for="session in sessionItems" :key="session.id">
                      <button
                        type="button"
                        class="vitehub-console__overview-row" data-focus-inset
                        :disabled="!session.agentName"
                        :aria-label="`Open ${session.agentName || 'Agent'} session ${session.context}, status ${session.status}${session.time ? `, ${session.time}` : ''}`"
                        @click="session.agentName && openSession(session.agentName, session.id)"
                      >
                        <span class="vitehub-console__overview-icon" aria-hidden="true">
                          <Status :tone="session.tone" />
                        </span>
                        <span class="vitehub-console__overview-name" :title="session.agentName">{{ session.agentName || "Agent Invocation" }}</span>
                        <span class="vitehub-console__overview-description font-mono text-xs" :title="session.context">{{ session.context }}</span>
                        <span class="vitehub-console__overview-meta">
                          <span>{{ session.status }}</span>
                          <span v-if="session.time" class="text-right tabular-nums">{{ session.time }}</span>
                        </span>
                      </button>
                    </li>
                  </template>
                </ul>
              </section>

              <section v-if="build" class="vitehub-overview__widget" aria-labelledby="console-home-deployment">
                <header class="vitehub-overview__widget-header">
                  <h2 id="console-home-deployment" class="text-sm font-semibold text-highlighted">Latest deployment</h2>
                  <a
                    v-if="compareUrl"
                    data-slot="button"
                    class="ms-auto"
                    title="Compare the live commit with the default branch on GitHub"
                    data-variant="ghost"
                    data-size="xs"
                    :href="compareUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span data-slot="label">Compare</span>
                  </a>
                </header>
                <div class="vitehub-overview__deployment">
                  <p v-if="build.commit?.message" class="line-clamp-2 text-sm text-highlighted wrap-anywhere">{{ build.commit.message }}</p>
                  <p class="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted">
                    <img v-if="authorAvatar && authorAvatar !== failedAvatar" :key="authorAvatar" :src="authorAvatar" alt="" width="16" height="16" class="size-4 shrink-0 rounded-full" loading="lazy" referrerpolicy="no-referrer" @error="failedAvatar = authorAvatar">
                    <span v-if="build.commit?.author ?? build.commit?.login" class="truncate">{{ build.commit?.author ?? build.commit?.login }}</span>
                    <ConsoleRelativeTime :value="build.time" class="shrink-0" />
                    <span v-if="build.commit?.branch" class="truncate font-mono">{{ build.commit.branch }}</span>
                    <span v-if="build.commit" class="shrink-0 font-mono">{{ build.commit.sha.slice(0, 7) }}</span>
                    <span v-if="projects.info.value?.vitehub" class="shrink-0 font-mono">ViteHub {{ projects.info.value.vitehub }}</span>
                  </p>
                </div>
              </section>
            </div>
          </div>
        </main>
      </template>
    </ConsoleDashboardPanel>
</template>

<style>
.vitehub-overview {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin-inline: auto;
  max-width: 72rem;
  padding: 1.25rem 1rem 1.5rem;
  width: 100%;
}

@media (min-width: 64rem) {
  .vitehub-overview {
    padding: 1.5rem 2rem;
  }
}

.vitehub-overview__header {
  align-items: center;
  display: flex;
  flex: none;
  gap: 0.75rem;
}

.vitehub-overview__kpis {
  display: grid;
  flex: none;
  gap: 0.75rem;
  grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
}

.vitehub-overview__kpi {
  background: var(--card, transparent);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  min-width: 0;
}

.vitehub-overview__kpi-body {
  align-content: start;
  border-radius: inherit;
  display: grid;
  gap: 0.125rem;
  height: 100%;
  padding: 0.75rem 1rem;
  transition: background-color 150ms ease;
}

.vitehub-overview__kpi-body[data-tone="error"] .vitehub-overview__kpi-value {
  color: var(--destructive, currentColor);
}

.vitehub-overview__kpi-value {
  color: var(--foreground);
  font-size: 1.5rem;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 2rem;
}

.vitehub-overview__grid {
  display: grid;
  gap: 1rem;
  grid-template-columns: minmax(0, 1fr);
}

.vitehub-overview__side {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-width: 0;
}

.vitehub-overview__widget {
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.vitehub-overview__widget-header {
  align-items: center;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex: none;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0.5rem 0.75rem 0.5rem 1rem;
}

.vitehub-overview__tiles {
  display: grid;
  gap: 0.5rem;
  grid-template-columns: repeat(auto-fill, minmax(min(12rem, 100%), 1fr));
  padding: 0.75rem;
}

.vitehub-overview__tile {
  align-items: center;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  display: flex;
  font-size: 0.8125rem;
  gap: 0.75rem;
  min-height: 3rem;
  padding-inline: 0.75rem;
  transition: background-color 150ms ease;
}

.vitehub-overview__activity {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 0.25rem;
}

.vitehub-overview__deployment {
  display: grid;
  gap: 0.5rem;
  padding: 0.75rem 1rem;
}

@media (min-width: 64rem) {
  .vitehub-overview__grid:has(.vitehub-overview__side) {
    grid-template-columns: minmax(0, 1fr) minmax(0, 24rem);
  }
}

@media (min-width: 64rem) and (min-height: 40rem) {
  .vitehub-overview--dashboard {
    height: 100svh;
    overflow: hidden;
  }

  .vitehub-overview__grid {
    flex: 1;
    grid-template-rows: minmax(0, 1fr);
  }

  .vitehub-overview__grid,
  .vitehub-overview__side,
  .vitehub-overview__widget,
  .vitehub-overview__tiles,
  .vitehub-overview__activity {
    min-height: 0;
  }

  .vitehub-overview__tiles,
  .vitehub-overview__activity {
    overflow-y: auto;
  }
}

@media (hover: hover) and (pointer: fine) {
  a.vitehub-overview__kpi-body:hover,
  .vitehub-overview__tile:hover {
    background: var(--muted);
  }
}

.vitehub-console__overview-mark {
  color: var(--foreground);
}

.vitehub-console__overview-row {
  align-items: center;
  border-radius: 0.375rem;
  display: flex;
  font-size: 0.8125rem;
  gap: 0.75rem;
  line-height: 1.25rem;
  min-height: 2.25rem;
  min-width: 0;
  padding-inline: 0.5rem;
  position: relative;
  text-align: left;
  transition: background-color 150ms ease;
  width: 100%;
}

.vitehub-console__overview-row:is(button, a) {
  cursor: pointer;
}

.vitehub-console__overview-row:disabled {
  cursor: default;
}

@media (hover: hover) and (pointer: fine) {
  .vitehub-console__overview-row:is(button, a):not(:disabled):hover {
    background: var(--muted);
  }
}

.vitehub-console__overview-icon {
  align-items: center;
  color: var(--muted-foreground);
  display: inline-flex;
  flex: none;
  height: 1rem;
  justify-content: center;
  pointer-events: none;
  width: 1rem;
}

.vitehub-console__overview-name {
  color: var(--foreground);
  flex: none;
  font-weight: 500;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vitehub-console__overview-description {
  color: var(--muted-foreground);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vitehub-console__overview-meta {
  align-items: center;
  color: var(--muted-foreground);
  display: inline-flex;
  flex: none;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  gap: 0.75rem;
  margin-inline-start: auto;
  white-space: nowrap;
}

@media (max-width: 40rem) {
  .vitehub-console__overview-name + .vitehub-console__overview-description {
    display: none;
  }
}
</style>
