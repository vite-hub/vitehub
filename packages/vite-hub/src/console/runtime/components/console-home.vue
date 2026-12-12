<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Status, type StatusTone } from "@vite-hub/ui";
import { useCollection } from "vite-hub/source/client";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { AgentInvocationStatus } from "./invocation";
import type { ConsoleSectionId } from "../sections";
import { encodeAgentRouteParam, resolveConsoleRouteName } from "../console-route";
import type { ConsoleNavigation } from "../client/sections";
import { consoleSectionDetails, groupConsoleSections, isConsoleToolSection } from "../sections";
import { consoleAddablePrimitives, openConsoleAddPrimitive } from "../client/add-primitive";
import { isConsoleSignInRequired, requestConsole } from "../client/request";
import { consoleNavigationError, loadConsoleNavigation, resolveConsoleSectionDetails } from "../client/sections";
import { recentTimestamp } from "../client/format";
import { accountAppStatusLabels } from "../client/account";
import { useConsoleApp } from "../client/app-identity";
import { consoleAuthorAvatarUrl, consoleCompareUrl, consoleFrameworkLabels, consoleHostLabels } from "../client/project-link";
import { useConsoleProjects } from "../client/project-session";
import ConsoleCommentOnSite from "./console-comment-on-site.vue";
import ConsoleMark from "./console-mark.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleSectionIcon from "./console-section-icon.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import { consoleClientErrorDiagnostics } from "../../../console-client-diagnostics";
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
  limit: 5,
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
const activityLoading = computed(() => loading.value || (recentSessions.pending.value && !sessionItems.value.length));
const activityShown = computed(() => agentsEnabled.value && (activityLoading.value || sessionItems.value.length > 0 || Boolean(recentSessions.error.value)));
const commentsEnabled = computed(() => sections.value.includes("comments"));
const build = computed(() => projects.info.value?.build);
const compareUrl = computed(() => consoleCompareUrl(build.value));
const authorAvatar = computed(() => build.value?.commit?.login && consoleAuthorAvatarUrl(build.value.commit.login));
const failedAvatar = ref<string>();
const siteUrl = computed(() => projects.current.value?.url ? `${projects.current.value.url.replace(/\/+$/, "")}/` : undefined);
const sessionItems = computed(() =>
  recentSessions.items.value.slice(0, 5).map((item) => ({
    agentName: item.agentName,
    context: item.excerpt || item.context,
    tone: Object.hasOwn(sessionStatusTones, item.status) ? sessionStatusTones[item.status] : "neutral",
    id: item.id,
    status: Object.hasOwn(sessionStatusLabels, item.status) ? sessionStatusLabels[item.status] : item.status,
    time: recentTimestamp(item.updatedAt, sessionsLoadedAt.value),
  })),
);
const addablePrimitives = computed(() => consoleAddablePrimitives(sections.value));
const buildSummary = computed(() => {
  const framework = build.value?.framework && [consoleFrameworkLabels[build.value.framework.name], build.value.framework.version].filter(Boolean).join(" ");
  const host = build.value?.host && consoleHostLabels[build.value.host.name];
  return [framework, host].filter(Boolean).join(" on ") || build.value?.commit?.branch || "Build";
});
const wideDetails = ref(false);
let wideDetailsQuery: MediaQueryList | undefined;
function showWideDetails(): void {
  wideDetails.value = wideDetailsQuery?.matches ?? false;
}

async function loadRecentSessions(): Promise<void> {
  sessionsLoadedAt.value = Date.now();
  await recentSessions.refresh();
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
  if (document.visibilityState !== "visible") return;
  if (loading.value || checking.value) returnedDuringRequest = true;
  else if (signedOut.value) void checkSession(false);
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
  wideDetailsQuery = window.matchMedia("(min-width: 64rem)");
  showWideDetails();
  wideDetailsQuery.addEventListener("change", showWideDetails);
  void loadSections().then(checkIfReturned);
  document.addEventListener("visibilitychange", checkOnReturn);
  window.addEventListener("focus", checkOnReturn);
});
onBeforeUnmount(() => {
  request++;
  wideDetailsQuery?.removeEventListener("change", showWideDetails);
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
      <template #header>
        <ConsolePageHeader title="Overview" :toggle="false">
          <template v-if="siteUrl || commentsEnabled" #right>
            <a v-if="siteUrl" data-slot="button" data-variant="outline" data-size="sm" data-compact :href="siteUrl" target="_blank" rel="noreferrer"><Icon name="i-lucide-external-link" data-slot="leadingIcon" /><span data-slot="label">Visit site</span></a>
            <ConsoleCommentOnSite v-if="commentsEnabled" />
          </template>
        </ConsolePageHeader>
      </template>

      <template #body>
        <main
          v-if="signedOut"
          class="flex flex-1 flex-col items-center justify-center px-6 pb-24 pt-12 text-center"
          aria-labelledby="console-home-signed-out"
        >
          <span class="vitehub-console__overview-mark grid size-10 place-items-center rounded-full border border-default" aria-hidden="true">
            <ConsoleMark class="size-[1.125rem]" />
          </span>
          <h2 id="console-home-signed-out" class="mt-4 text-base font-semibold text-balance text-highlighted">The app refused this Console</h2>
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
        <main v-else class="vitehub-console-page">
          <ConsoleState
            v-if="!loading && error && !availableSections.length"
            icon="i-lucide-cloud-off"
            title="Could not load sections"
            :error="error"
            :retry="loadSections"
          />
          <div v-else class="vitehub-overview">
            <aside class="vitehub-overview__details" aria-label="App details">
              <dl>
                <div v-if="app.host" class="vitehub-overview__detail">
                  <dt class="vitehub-overview__detail-key">Domain</dt>
                  <dd class="vitehub-overview__detail-value"><a :href="siteUrl" target="_blank" rel="noreferrer" class="truncate hover:underline" data-touch-exact>{{ app.host }}</a></dd>
                </div>
                <div v-if="!loading" class="vitehub-overview__detail">
                  <dt class="vitehub-overview__detail-key">Status</dt>
                  <dd class="vitehub-overview__detail-value"><Status :tone="error ? 'warning' : 'success'" /><span class="truncate">{{ accountAppStatusLabels[error ? "unreachable" : "connected"] }}</span></dd>
                </div>
                <div v-if="build" class="vitehub-overview__detail">
                  <dt class="vitehub-overview__detail-key">Deployed</dt>
                  <dd class="vitehub-overview__detail-value">
                    <ConsoleRelativeTime :value="build.time" class="shrink-0" />
                    <template v-if="build.commit?.author ?? build.commit?.login">
                      <img v-if="authorAvatar && authorAvatar !== failedAvatar" :key="authorAvatar" :src="authorAvatar" alt="" width="16" height="16" class="size-4 shrink-0 rounded-full" loading="lazy" referrerpolicy="no-referrer" @error="failedAvatar = authorAvatar">
                      <span class="truncate text-muted">by {{ build.commit?.author ?? build.commit?.login }}</span>
                    </template>
                  </dd>
                </div>
                <div v-if="!build && projects.info.value?.vitehub" class="vitehub-overview__detail">
                  <dt class="vitehub-overview__detail-key">ViteHub</dt>
                  <dd class="vitehub-overview__detail-value font-mono text-xs">{{ projects.info.value.vitehub }}</dd>
                </div>
              </dl>
              <details v-if="build" class="vitehub-overview__more" :open="wideDetails">
                <summary class="vitehub-overview__detail vitehub-overview__summary" data-focus-inset>
                  <span class="vitehub-overview__detail-key">Build</span>
                  <span class="vitehub-overview__detail-value"><span class="truncate">{{ buildSummary }}</span></span>
                  <Icon name="i-lucide-chevron-down" class="vitehub-overview__chevron" />
                </summary>
                <dl>
                  <div v-if="build.host" class="vitehub-overview__detail">
                    <dt class="vitehub-overview__detail-key">Host</dt>
                    <dd class="vitehub-overview__detail-value"><span>{{ consoleHostLabels[build.host.name] }}</span><span class="min-w-0 truncate font-mono text-xs text-muted" :title="build.host.preset">{{ build.host.preset }}</span></dd>
                  </div>
                  <div v-if="build.framework" class="vitehub-overview__detail">
                    <dt class="vitehub-overview__detail-key">Framework</dt>
                    <dd class="vitehub-overview__detail-value"><span>{{ consoleFrameworkLabels[build.framework.name] }}</span><span v-if="build.framework.version" class="min-w-0 truncate font-mono text-xs" :title="build.framework.version">{{ build.framework.version }}</span></dd>
                  </div>
                  <div v-if="projects.info.value?.vitehub" class="vitehub-overview__detail">
                    <dt class="vitehub-overview__detail-key">ViteHub</dt>
                    <dd class="vitehub-overview__detail-value font-mono text-xs">{{ projects.info.value.vitehub }}</dd>
                  </div>
                  <div v-if="build.commit" class="vitehub-overview__detail">
                    <dt class="vitehub-overview__detail-key">Source</dt>
                    <dd class="vitehub-overview__detail-value font-mono text-xs">
                      <span v-if="build.commit.branch" class="min-w-0 truncate" :title="build.commit.branch">{{ build.commit.branch }}</span>
                      <span class="shrink-0 text-muted">{{ build.commit.sha.slice(0, 7) }}</span>
                      <a
                        v-if="compareUrl"
                        data-slot="button"
                        class="ms-auto -me-2 font-sans"
                        title="Compare the live commit with the default branch on GitHub"
                        data-variant="ghost"
                        data-size="xs"
                        :href="compareUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span data-slot="label">Compare</span>
                      </a>
                    </dd>
                  </div>
                  <div v-if="build.commit?.message" class="vitehub-overview__detail">
                    <dt class="vitehub-overview__detail-key">Commit</dt>
                    <dd class="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">{{ build.commit.message }}</dd>
                  </div>
                </dl>
              </details>
            </aside>

            <div class="grid min-w-0 content-start gap-8">
              <section v-if="activityShown" class="grid gap-2" aria-labelledby="console-home-activity">
                <h2 id="console-home-activity" class="text-sm font-semibold text-highlighted">Recent activity</h2>
                <ul class="vitehub-console__overview-list">
                  <li v-if="activityLoading" class="grid gap-2 px-2 py-1.5" aria-hidden="true">
                    <div v-for="index in 3" :key="index" data-slot="skeleton" aria-hidden="true" class="h-7" />
                  </li>
                  <template v-else>
                    <li v-if="recentSessions.error.value" class="vitehub-console__overview-row">
                      <Icon name="i-lucide-cloud-off" class="vitehub-console__overview-icon" />
                      <span class="vitehub-console__overview-description">Could not load recent sessions.</span>
                      <Button class="ms-auto" data-variant="ghost" data-size="xs" @click="loadRecentSessions"><span data-slot="label">Try again</span></Button>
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
                          <span class="font-sans">{{ session.status }}</span>
                          <span v-if="session.time" class="w-12 text-right tabular-nums">{{ session.time }}</span>
                        </span>
                      </button>
                    </li>
                    <li v-if="sessionItems.length">
                      <button type="button" class="vitehub-console__overview-row text-muted" data-focus-inset @click="openSection(consoleSectionDetails.agents.routeName)">
                        <Icon name="i-lucide-arrow-right" class="vitehub-console__overview-icon" />
                        <span>View all sessions</span>
                      </button>
                    </li>
                  </template>
                </ul>
              </section>

              <div v-if="loading" class="vitehub-overview__primitives" aria-hidden="true">
                <div v-for="index in skeletonRows" :key="index" data-slot="skeleton" aria-hidden="true" class="my-2 h-6" />
              </div>
              <section v-else-if="!primitiveRows.length" class="grid justify-items-start gap-1 rounded-lg border border-default p-4" aria-labelledby="console-home-start">
                <h2 id="console-home-start" class="text-sm font-medium text-highlighted">Add your first primitive</h2>
                <p class="max-w-md text-sm text-pretty text-muted">No primitive in this app has a Console page yet.</p>
                <Button class="mt-3" data-variant="solid" data-size="sm" @click="openConsoleAddPrimitive()"><Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add primitive</span></Button>
              </section>
              <section v-else class="grid gap-2" aria-labelledby="console-home-primitives">
                <div class="flex items-center justify-between gap-2">
                  <h2 id="console-home-primitives" class="text-sm font-semibold text-highlighted">Primitives</h2>
                  <button v-if="addablePrimitives.length" type="button" class="vitehub-overview__add" @click="openConsoleAddPrimitive()">
                    <Icon name="i-lucide-plus" class="size-4 shrink-0" />
                    Add primitive
                  </button>
                </div>
                <ul aria-label="Primitives" class="vitehub-overview__primitives">
                  <li v-for="section in primitiveRows" :key="section.id" class="min-w-0">
                    <RouterLink
                      :to="{ name: resolveConsoleRouteName(route.name, section.routeName) }"
                      class="vitehub-console__overview-row vitehub-overview__primitive"
                      data-focus-inset
                    >
                      <ConsoleSectionIcon :icon="section.icon" class="vitehub-console__overview-icon" />
                      <span class="truncate font-medium text-highlighted">{{ section.label }}</span>
                      <span v-if="section.metric" class="vitehub-console__overview-meta">{{ section.metric }}</span>
                    </RouterLink>
                  </li>
                </ul>
              </section>
            </div>
          </div>
        </main>
      </template>
    </ConsoleDashboardPanel>
</template>

<style>
.vitehub-overview {
  align-items: start;
  display: grid;
  gap: 1.5rem;
}

@media (min-width: 64rem) {
  .vitehub-overview {
    grid-template-columns: minmax(0, 1fr) 20rem;
  }

  .vitehub-overview__details {
    grid-column: 2;
    grid-row: 1;
  }
}

.vitehub-overview__primitives {
  column-gap: 0.5rem;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
  margin-inline: -0.5rem;
}

.vitehub-overview__primitive {
  min-height: 2.5rem;
}

.vitehub-overview__details {
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  font-size: 0.8125rem;
  overflow: hidden;
  padding-block: 0.25rem;
}

.vitehub-overview__detail {
  align-items: center;
  display: flex;
  gap: 0.75rem;
  min-height: 2.25rem;
  padding-inline: 0.875rem;
  width: 100%;
}

.vitehub-overview__detail-key {
  color: var(--muted-foreground);
  flex: none;
  width: 4.75rem;
}

.vitehub-overview__detail-value {
  align-items: center;
  display: flex;
  flex: 1;
  gap: 0.375rem;
  min-width: 0;
}

.vitehub-overview__summary {
  cursor: pointer;
  list-style: none;
}

.vitehub-overview__summary::-webkit-details-marker {
  display: none;
}

@media (min-width: 64rem) {
  .vitehub-overview__summary {
    display: none;
  }
}

.vitehub-overview__chevron {
  color: var(--muted-foreground);
  flex: none;
  height: 1rem;
  width: 1rem;
}

.vitehub-overview__more[open] .vitehub-overview__chevron {
  rotate: 180deg;
}

.vitehub-overview__add {
  align-items: center;
  border-radius: 0.375rem;
  color: var(--muted-foreground);
  cursor: pointer;
  display: inline-flex;
  font-size: 0.75rem;
  font-weight: 500;
  gap: 0.25rem;
  height: 1.75rem;
  margin-inline-end: -0.5rem;
  padding-inline: 0.5rem;
  transition: background-color 150ms ease, color 150ms ease;
}

@media (pointer: coarse) {
  .vitehub-overview__add {
    height: 2.75rem;
  }
}

@media (hover: hover) {
  .vitehub-overview__summary:hover,
  .vitehub-overview__add:hover {
    background: var(--muted);
    color: var(--foreground);
  }
}

.vitehub-console__overview-mark {
  color: var(--foreground);
}

.vitehub-console__overview-list {
  display: flex;
  flex-direction: column;
  margin-inline: -0.5rem;
  min-width: 0;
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

@media (hover: hover) {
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
