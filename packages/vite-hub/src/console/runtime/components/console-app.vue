<script setup lang="ts">
import { AgentInvocationList } from "./invocation/agent-invocation-list";
import {
  agentInvocationContext,
  agentInvocationExternalUrl,
  agentInvocationProject,
  agentInvocationTitle,
} from "./invocation/invocation-display";
import { Button } from "@ui-sdk/vue/button";
import { useAgentInvocation, useAgentInvocations } from "vite-hub/agent/vue";
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  resolveConsoleAgentInvocation,
  resolveConsoleAgentInvocationOptions,
  resolveConsoleNewChatAgent,
} from "./console-new-chat";
import {
  readConsoleAgentListOpen,
  rememberConsoleAgentListOpen,
  resolveConsoleAgentCatalog,
  resolveConsoleAgentRows,
} from "./console-agent-list";

import type { ConsoleCommand } from "../client/command-search";
import type {
  AgentInvocationConfiguration,
  AgentInvocationListItem,
  AgentInvocationView,
} from "./invocation";
import {
  routableAgentName,
  decodeAgentRouteParam,
  encodeAgentRouteParam,
  resolveConsoleRouteName,
  resolveUsageSessionsAgent,
} from "../console-route";
import { consoleEmptyDocs, consoleEmptyPrompt } from "../client/prompts/empty";
import { isConsoleSignInRequired, isRetryableConsoleRequestError, requestConsole } from "../client/request";
import { queryChoice, querySelection, queryText, useConsoleQuery, writeConsoleQuery } from "../client/route-query";
import { useConsoleConnectionUnavailable } from "./console-connection";
import { rememberConsoleSection } from "../sections";
import ConsoleConnectionState from "./console-connection-state.vue";
import ConsoleState from "./console-state.vue";
import ConsoleInvocationComposer from "./console-invocation-composer.vue";
import ConsoleMark from "./console-mark.vue";
import ConsoleSessionLoading from "./console-session-loading.vue";
import { inspectorView, sessionView } from "./invocation/session-views";
import ConsoleSessionNavbar from "./console-session-navbar.vue";
import { createConsoleInvocationDeletion } from "../client/invocation-deletion";
import ConsoleSessionCancel from "./console-session-cancel.vue";
import ConsoleSessionActions from "./console-session-actions.vue";
import type { ConsoleSessionRerun } from "./console-session-actions.vue";
import ConsoleEmpty from "./console-empty.vue";
import ConsoleSearch from "./console-search.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsolePopover from "./console-popover.vue";
import ConsoleCommandList from "./console-command-list.vue";
import { createSessionFilterHandler, sessionFilterGroups as buildSessionFilterGroups, sessionAgentScope } from "./console-session-filters";
import { formatConsoleUsageCost, formatConsoleUsageTokens } from "./console-usage-model";
import { refreshCapabilityFilteredInvocations, useConsoleSessionBootstrap } from "./console-session-bootstrap";
import { hasActiveConsoleInvocations, resolveConsoleInvocationListPollInterval } from "./console-polling";
import "./console-session.css";
import ConsoleTooltip from "./console-tooltip.vue";
import "./invocation/invocation.css";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import ConsoleDashboardSidebar from "./console-dashboard-sidebar.vue";

const AgentInvocation = defineAsyncComponent({
  ...sessionView,
  loader: () => import("./invocation/agent-invocation").then(module => module.AgentInvocation),
});
const ConsoleAgentSession = defineAsyncComponent({
  ...sessionView,
  loader: () => import("./console-agent-session.vue"),
});
const ConsoleSessionInspector = defineAsyncComponent({ ...inspectorView, loader: () => import("./console-session-inspector.vue") });
const ConsoleUsage = defineAsyncComponent(() => import("./console-usage.vue"));

const route = useRoute();
const router = useRouter();
const props = defineProps<{
  agentsBase: string;
  apiBase: string;
  capabilitiesBase: string;
  definitionsBase: string;
  kvBase: string;
  searchBase: string;
  sectionsBase: string;
  usageBase: string;
}>();
const initialAgentParam = decodeAgentRouteParam(route.params.agent);
const selectedInvocationId = ref<string>();
const selectedAgentName = ref(initialAgentParam?.trim() ? initialAgentParam : undefined);
const newChatAgentName = ref<string>();
const inspectorViewNames = ["details", "trace", "workspace", "capabilities", "diff"] as const;
const sessionQuery = {
  capability: querySelection({ history: "replace" }),
  details: queryChoice(["closed", "open", "max"], "closed", { history: "push" }),
  file: querySelection(),
  origin: querySelection({ history: "replace" }),
  q: queryText(),
  tab: queryChoice(inspectorViewNames, "details", { history: "push" }),
  triggeredBy: querySelection({ history: "replace" }),
};
const {
  capability: selectedCapabilityId,
  details: detailsView,
  file: inspectorSelectedPath,
  origin: selectedOrigin,
  q: sessionSearch,
  tab: inspectorTab,
  triggeredBy: selectedTriggeredBy,
} = useConsoleQuery(sessionQuery, {
  active: current => ["vitehub-console-agents", "vitehub-console-agent", "vitehub-console-invocation"]
    .some(name => current.name === resolveConsoleRouteName(current.name, name)),
  onRestore(names) {
    if (names.includes("capability") || names.includes("triggeredBy")) scheduleInvocationListRefresh();
    if (names.includes("tab") || names.includes("file") || (names.includes("details") && detailsOpen.value)) showInspectorSurface();
  },
});
function currentSessionQuery() {
  return writeConsoleQuery(sessionQuery, {
    capability: selectedCapabilityId.value,
    details: detailsView.value,
    file: inspectorSelectedPath.value,
    origin: selectedOrigin.value,
    q: sessionSearch.value,
    tab: inspectorTab.value,
    triggeredBy: selectedTriggeredBy.value,
  }, { ...route.query, scope: sessionScopeQuery.value });
}
function keptSessionQuery(options: { closeDetails?: boolean } = {}) {
  return writeConsoleQuery(sessionQuery, {
    capability: selectedCapabilityId.value,
    origin: selectedOrigin.value,
    q: sessionSearch.value,
    triggeredBy: selectedTriggeredBy.value,
    ...(options.closeDetails ? {} : { details: detailsView.value, tab: inspectorTab.value }),
  }, { scope: sessionScopeQuery.value });
}
const filterOpen = ref(false);
const capabilityIds = ref<string[]>([]);
const triggeredByValues = ref<string[]>([]);
const capabilitiesLoading = ref(false);
const capabilitiesError = ref<unknown>();
const initialBootstrapPending = ref(!selectedAgentName.value);
const agentNames = ref<string[]>([]);
const historicalAgentNames = ref<string[]>([]);
const sessionAgentNames = computed(() => [...agentNames.value, ...historicalAgentNames.value]);
const agentsLoading = ref(true);
const agentsError = ref<unknown>();
interface ConsoleAgentProfile {
  id: string;
  label?: string;
}
const agentInvocationOptions = ref<Record<string, { profiles: ConsoleAgentProfile[] }>>({});
const agentRunners = ref(new Map<string, string>());
const nowMs = ref(Date.now());
const sessionsOpen = ref(route.query.sessions === "open");
const detailsOpen = computed({
  get: () => detailsView.value !== "closed",
  set: (open: boolean) => {
    detailsView.value = !open ? "closed" : detailsView.value === "max" ? "max" : "open";
  },
});
const detailsMaximized = computed({
  get: () => detailsView.value === "max",
  set: (maximized: boolean) => {
    detailsView.value = maximized ? "max" : detailsView.value === "closed" ? "closed" : "open";
  },
});
const inspectorActiveSurface = ref("");
const inspectorOpenViews = ref<Array<(typeof inspectorViewNames)[number]>>([]);
const inspectorOpenPaths = ref<string[]>([]);
function showInspectorSurface(): void {
  const path = inspectorSelectedPath.value;
  if (path) {
    if (!inspectorOpenPaths.value.includes(path)) inspectorOpenPaths.value = [...inspectorOpenPaths.value, path];
    if (inspectorTab.value === "workspace") {
      inspectorActiveSurface.value = `file:${path}`;
      return;
    }
  }
  const view = inspectorTab.value;
  if (!inspectorOpenViews.value.includes(view)) inspectorOpenViews.value = [...inspectorOpenViews.value, view];
  inspectorActiveSurface.value = `view:${view}`;
}
if (detailsOpen.value || inspectorSelectedPath.value || inspectorTab.value !== "details") showInspectorSurface();
const inspectorWorkspaceIdentity = ref<string>();
const selectedActivityId = ref<string>();
const isDesktop = ref(false);
const pageVisible = ref(!import.meta.env.SSR && !document.hidden && document.visibilityState !== "hidden");
const refreshing = ref(false);
let clock: ReturnType<typeof setInterval> | undefined;
let agentsRetry: ReturnType<typeof setTimeout> | undefined;
let media: MediaQueryList | undefined;
let agentsRequest: AbortController | undefined;
let capabilityIdsRequest: AbortController | undefined;
let refreshCount = 0;
let invocationListRefreshQueued = false;
const sessionPollingEnabled = computed(
  () =>
    pageVisible.value &&
    route.name !== resolveConsoleRouteName(route.name, "vitehub-console-usage"),
);
const hasActiveListInvocations = ref(false);
const listPollError = ref<unknown>();
const listPollInterval = computed(() => resolveConsoleInvocationListPollInterval({ enabled: sessionPollingEnabled.value, error: listPollError.value, hasActiveInvocations: hasActiveListInvocations.value, retryableError: Boolean(listPollError.value) && isRetryableConsoleRequestError(listPollError.value) }));
const isUsageRoute = computed(
  () => route.name === resolveConsoleRouteName(route.name, "vitehub-console-usage"),
);

async function openSessionsFromUsage(): Promise<void> {
  const agent = resolveUsageSessionsAgent(route.query, selectedAgentName.value);
  if (agent === "") selectedAgentName.value = undefined;
  await router.push({
    name: resolveConsoleRouteName(route.name, agent ? "vitehub-console-agent" : "vitehub-console-agents"),
    ...(agent ? { params: { agent: encodeAgentRouteParam(agent) } } : {}),
    query: { sessions: "open", scope: agent === "" ? "unnamed" : undefined },
  });
  sessionsOpen.value = true;
}

const sessionScope = computed(() => sessionAgentScope(decodeAgentRouteParam(route.params.agent), route.query.scope));
const sessionScopeQuery = computed(() => sessionScope.value === "" ? "unnamed" : sessionScope.value ? undefined : "all");
const matchesSessionAgent = (name?: string) => sessionScope.value === undefined || (name ?? "") === sessionScope.value;
watch(sessionScope, scheduleInvocationListRefresh);
const list = useAgentInvocations({
  baseURL: props.apiBase,
  immediate: pageVisible.value && !isUsageRoute.value,
  pollInterval: listPollInterval,
  request: requestConsole,
  requestSummaries: requestConsole,
  watch: false,
  query: computed(() => {
    const query: { agent?: string; capability?: string; limit: number; triggeredBy?: string } = { limit: 50 };
    if (sessionScope.value) query.agent = sessionScope.value;
    if (selectedCapabilityId.value) query.capability = selectedCapabilityId.value;
    if (selectedTriggeredBy.value) query.triggeredBy = selectedTriggeredBy.value;
    return query;
  }),
});
const selectedSummary = computed(() =>
  list.invocations.value.find((invocation) => invocation.id === selectedInvocationId.value),
);
const deletedInvocations = createConsoleInvocationDeletion();
const matchesOrigin = (origin?: string) => !selectedOrigin.value || selectedOrigin.value === (origin === "otlp" ? "otlp" : "native");
const firstMatchingInvocation = computed(() => {
  const first = list.invocations.value.find(item => matchesSessionAgent(item.agentName) && matchesOrigin(item.origin) && !deletedInvocations.has(item.id) && matchesSessionSearch({ id: item.id, title: agentInvocationTitle(item) }));
  return first?.origin === "otlp" && !routableAgentName(first.agentName) ? { ...first, agentName: undefined } : first;
});
const unscopedInvocation = computed(() => !route.params.agent && typeof route.query.invocation === "string" ? route.query.invocation : undefined);
const bootstrapNames = computed(() => {
  const first = firstMatchingInvocation.value;
  return sessionScope.value === "" || unscopedInvocation.value || (!route.params.agent && !selectedAgentName.value && first?.origin === "otlp" && !first.agentName)
    ? [] : sessionAgentNames.value;
});
const { selectAgentName } = useConsoleSessionBootstrap({
  agentNames: bootstrapNames,
  firstInvocation: firstMatchingInvocation,
  initialBootstrapPending,
  isUsageRoute,
  isLoading: list.isLoading,
  scheduleRefresh: scheduleInvocationListRefresh,
  selectedAgentName,
});
const selectedDetailStatus = ref<{
  origin?: string;
  id: string;
  status: AgentInvocationListItem["status"];
}>();
const selectedDetailError = ref<unknown>();
const initialSessionLoading = computed(
  () =>
    !selectedInvocationId.value &&
    !selectedAgentInvocation.value &&
    (agentsLoading.value || list.isLoading.value),
);
const detailPollInterval = computed(() => {
  if (!sessionPollingEnabled.value || !selectedInvocationId.value) return false;
  if (selectedDetailError.value) {
    return isRetryableConsoleRequestError(selectedDetailError.value) ? 3_000 : false;
  }
  const detailStatus = selectedDetailStatus.value;
  if (detailStatus?.id === selectedInvocationId.value && detailStatus.origin === "otlp") return 3_000;
  const status = detailStatus?.id === selectedInvocationId.value ? detailStatus.status : undefined;
  return status === "completed" || status === "failed" || status === "cancelled" ? false : 3_000;
});
const detail = useAgentInvocation(selectedInvocationId, {
  baseURL: props.apiBase,
  immediate: pageVisible.value,
  pollInterval: detailPollInterval,
  request: requestConsole,
});
watch(
  [() => detail.error.value, () => list.error.value, () => list.invocations.value, () => list.remainingStatuses.value, selectedDetailStatus],
  ([detailError, listError, invocations, remaining, detailStatus]) => {
    selectedDetailError.value = detailError;
    listPollError.value = listError;
    hasActiveListInvocations.value = hasActiveConsoleInvocations(invocations, remaining, detailStatus?.status);
  },
  { flush: "sync", immediate: true },
);

const connectionUnavailable = useConsoleConnectionUnavailable(() => ({
  errors: [agentsError.value, list.error.value, detail.error.value],
  pending: refreshing.value || agentsLoading.value || list.isLoading.value || detail.isLoading.value,
}));

const sessionsSignInError = computed(() =>
  [agentsError.value, list.error.value].find((error) => isConsoleSignInRequired(error)),
);
const sessionsPanelError = computed(() =>
  sessionsSignInError.value ?? (!connectionUnavailable.value && agentsError.value && list.error.value ? agentsError.value : undefined),
);

const invocationItems = computed<AgentInvocationListItem[]>(() =>
  list.invocations.value.map<AgentInvocationListItem>((invocation) => ({
    agent: invocation.agentName,
    channel: invocation.channelId ? invocation.origin || invocation.channelId : undefined,
    context:
      [invocationCostDisplay(invocation), invocationListContext(invocation)]
        .filter((value): value is string => Boolean(value))
        .join(" · ") || undefined,
    harness: invocation.origin === "otlp" ? stringValue(invocation.annotations?.["otlp.harness"]) || "otlp" : undefined,
    id: invocation.id,
    origin: invocation.origin === "otlp" ? "otlp" : "native",
    project: agentInvocationProject(invocation) === invocation.agentName ? undefined : agentInvocationProject(invocation),
    provider:
      stringValue(invocation.annotations?.["agent.model.provider"]) ||
      (invocation.id === selectedInvocationId.value
        ? invocationView.value?.configuration?.driver?.model?.provider ||
          invocationView.value?.configuration?.driver?.provider
        : undefined),
    startedAt: invocation.startedAt,
    status: invocation.status,
    title: agentInvocationTitle(invocation),
    updatedAt: invocation.updatedAt || invocation.startedAt || invocation.createdAt,
  })).filter(item => matchesSessionAgent(item.agent) && matchesSessionSearch(item) && matchesOrigin(item.origin)),
);
function matchesSessionSearch(item: Pick<AgentInvocationListItem, "id" | "title">): boolean {
  const query = sessionSearch.value.trim().toLowerCase();
  return !query || `${item.title ?? ""} ${item.id}`.toLowerCase().includes(query);
}
const needsFirstAgent = computed(() =>
  !agentsLoading.value && !agentsError.value && !sessionAgentNames.value.length && !invocationItems.value.length,
);
const hasMultipleAgents = computed(() => agentNames.value.length > 1);
const selectedAgentInvocation = computed(() =>
  resolveConsoleAgentInvocation(selectedAgentName.value, agentInvocationOptions.value),
);
const selectedAgentRunner = computed(() => selectedAgentName.value && agentRunners.value.get(selectedAgentName.value));
const newChatTargetName = computed(() =>
  resolveConsoleNewChatAgent(selectedAgentName.value, agentInvocationOptions.value),
);
const agentListOpen = ref(readConsoleAgentListOpen());
const showAllAgents = ref(false);
const agentRows = computed(() =>
  resolveConsoleAgentRows(agentNames.value, selectedAgentName.value, showAllAgents.value),
);
const searchActions = computed<ConsoleCommand[]>(() =>
  newChatTargetName.value
    ? [{
        description: `Start a session with ${newChatTargetName.value}`,
        icon: "i-lucide-square-pen",
        label: "New chat",
        onSelect: () => void startNewChat(),
      }]
    : [],
);
const activeFilterCount = computed(() => Number(Boolean(selectedCapabilityId.value)) + Number(Boolean(selectedTriggeredBy.value)) + Number(Boolean(selectedOrigin.value)));
const sessionFilterGroups = computed(() =>
  buildSessionFilterGroups(capabilityIds.value, triggeredByValues.value),
);
const selectedFilterValues = computed(() => ({
  capability: selectedCapabilityId.value,
  origin: selectedOrigin.value,
  triggeredBy: selectedTriggeredBy.value,
}));
const selectedSessionFilters = computed(() =>
  sessionFilterGroups.value
    .flatMap((group) => group.items)
    .filter((item) => item.value === selectedFilterValues.value[item.kind]),
);
const selectedSessionFilterIds = computed(() => selectedSessionFilters.value.map((item) => item.id));
const routeInvocation = computed(() => {
  const value = route.params.invocation || unscopedInvocation.value;
  return Array.isArray(value) ? value[0] : value;
});
const routeAgent = computed(() => {
  return decodeAgentRouteParam(route.params.agent);
});
const invocationView = computed<AgentInvocationView | undefined>(() => {
  const invocation = detail.invocation.value;
  if (!invocation || invocation.id !== selectedInvocationId.value) return;
  if (selectedAgentName.value && invocation.agentName !== selectedAgentName.value) return;
  const persistedConfiguration = invocationConfiguration(record(invocation)?.configuration);
  const configuration = persistedConfiguration ?? observedConfiguration(detail.observations.value);
  const view: AgentInvocationView = {
    ...invocation,
    observations: detail.observations.value,
  };
  if (configuration) {
    const configured = detail.observations.value.findLast(
      (entry) => entry.name === "vitehub.agent.configured",
    );
    view.configuration = {
      ...configuration,
      truncated: configured?.attributes?.["vitehub.agent.configurationTruncated"] === true,
    };
  }
  return view;
});
const selectedDisplay = computed(() => invocationView.value ?? selectedSummary.value);
const selectedRefreshable = computed(() =>
  selectedDisplay.value?.origin === "otlp" || selectedDisplay.value?.status === "pending" || selectedDisplay.value?.status === "running",
);
const selectedActions = computed(() => {
  const invocation = invocationView.value;
  const actions = record(record(detail.invocation.value)?.actions);
  if (!invocation || (!invocation.agentName && invocation.origin !== "otlp") || !actions) return;
  const rerun = record(actions.rerun);
  const prompt = stringValue(rerun?.prompt);
  const invokerProfileId = stringValue(rerun?.invokerProfileId);
  return {
    agent: invocation.agentName ?? "",
    deletable: record(actions.delete)?.available === true,
    deleteUnavailableReason: stringValue(record(actions.delete)?.reason),
    id: invocation.id,
    rerun: (rerun?.available === true && prompt
      ? { available: true, prompt, ...(invokerProfileId ? { invokerProfileId } : {}) }
      : { available: false, reason: stringValue(rerun?.reason) ?? "unavailable" }) satisfies ConsoleSessionRerun,
  };
});
const selectedCancel = computed(() => {
  const invocation = invocationView.value;
  const actions = record(record(detail.invocation.value)?.actions);
  if (!invocation || record(actions?.cancel)?.available !== true) return;
  const summary = record(invocation);
  const notEnforcedBy = stringValue(summary?.cancelNotEnforcedBy);
  const cancel: {
    cancelRequested: boolean;
    id: string;
    notEnforcedBy?: string;
    terminal: boolean;
  } = {
    cancelRequested: Boolean(stringValue(summary?.cancelRequestedAt)),
    id: invocation.id,
    terminal: invocation.status !== "pending" && invocation.status !== "running",
  };
  if (notEnforcedBy) cancel.notEnforcedBy = notEnforcedBy;
  return cancel;
});
const selectedCost = computed(() => invocationCostDisplay(selectedDisplay.value));
const selectedTokens = computed(() => invocationTokenDisplay(selectedDisplay.value));
const selectedTitle = computed(() =>
  selectedDisplay.value
    ? agentInvocationTitle(selectedDisplay.value)
    : selectedAgentName.value || "ViteHub Console",
);
const selectedProject = computed(() =>
  selectedDisplay.value
    ? selectedDisplay.value.agentName || selectedAgentName.value || ""
    : selectedAgentName.value || "",
);
const selectedExternalUrl = computed(() =>
  selectedDisplay.value ? agentInvocationExternalUrl(selectedDisplay.value) : undefined,
);

function toggleDetails(): void {
  detailsOpen.value = !detailsOpen.value;
  if (detailsOpen.value && !inspectorActiveSurface.value) showInspectorSurface();
}

function selectActivity(id: string): void {
  selectedActivityId.value = undefined;
  if (!isDesktop.value) detailsOpen.value = false;
  void nextTick(() => {
    selectedActivityId.value = id;
  });
}

function closeDetails(): void {
  detailsOpen.value = false;
  detailsMaximized.value = false;
}

watch([detailsOpen, detailsMaximized], () => {
  const focused = document.activeElement;
  const panel = focused instanceof HTMLElement ? focused.closest(".vitehub-console__session-panel") : null;
  if (!isDesktop.value || !(focused instanceof HTMLElement) || !panel) return;
  const part = focused.dataset.part;
  void nextTick(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const same = detailsOpen.value && part ? panel.querySelector(`[data-part="${CSS.escape(part)}"]`) : null;
    const tab = detailsOpen.value && part !== "session-details-toggle" ? panel.querySelector(".session-inspector [aria-selected='true']") : null;
    const target = same ?? tab ?? panel.querySelector("[data-part='session-details-toggle']");
    if (target instanceof HTMLElement) target.focus();
  });
});

async function loadCapabilityIds(): Promise<void> {
  capabilityIdsRequest?.abort();
  const controller = new AbortController();
  capabilityIdsRequest = controller;
  capabilitiesLoading.value = true;
  try {
    const value = record(
      await requestConsole(props.capabilitiesBase, {
        query: sessionScope.value ? { agent: sessionScope.value } : undefined,
        signal: controller.signal,
      }),
    );
    const ids = Array.isArray(value?.capabilities)
      ? value.capabilities.map(stringValue).filter((id): id is string => Boolean(id?.trim()))
      : [];
    const people = Array.isArray(value?.triggeredBy)
      ? value.triggeredBy.map(stringValue).filter((name): name is string => Boolean(name?.trim()))
      : [];
    if (capabilityIdsRequest === controller) {
      capabilityIds.value = [...new Set(ids.map((id) => id.trim()))].sort();
      triggeredByValues.value = [...new Set(people.map((name) => name.trim()))].sort((left, right) => left.localeCompare(right));
      capabilitiesError.value = undefined;
      if (selectedCapabilityId.value && !capabilityIds.value.includes(selectedCapabilityId.value)) {
        selectedCapabilityId.value = undefined;
        scheduleInvocationListRefresh();
      }
      if (selectedTriggeredBy.value && !triggeredByValues.value.includes(selectedTriggeredBy.value)) {
        selectedTriggeredBy.value = undefined;
        scheduleInvocationListRefresh();
      }
    }
  } catch (error) {
    if (error instanceof Object && "name" in error && error.name === "AbortError") return;
    if (capabilityIdsRequest === controller) capabilitiesError.value = error;
  } finally {
    if (capabilityIdsRequest === controller) {
      capabilityIdsRequest = undefined;
      capabilitiesLoading.value = false;
    }
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numericValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function invocationUsage(value: unknown): Record<string, unknown> | undefined {
  return record(record(value)?.usage);
}

function invocationListContext(invocation: Parameters<typeof agentInvocationContext>[0]): string | undefined {
  const context = agentInvocationContext(invocation);
  return invocation.channelId && context === invocation.threadId ? undefined : context;
}

function invocationCostDisplay(value: unknown): string | undefined {
  const cost = record(invocationUsage(value)?.cost);
  const usd = stringValue(cost?.usd);
  return usd ? formatConsoleUsageCost(usd, cost?.estimated === true) : stringValue(cost?.display);
}

function invocationTokenDisplay(value: unknown): string | undefined {
  const total = numericValue(invocationUsage(value)?.totalTokens);
  return total === undefined ? undefined : formatConsoleUsageTokens(total);
}

function invocationConfiguration(value: unknown): AgentInvocationConfiguration | undefined {
  const configuration = record(value);
  if (!configuration) return;
  // SAFETY: Persisted configuration is server-owned JSON and the console treats every field as optional.
  return configuration as AgentInvocationConfiguration;
}

function observedConfiguration(
  entries: AgentInvocationView["observations"],
): AgentInvocationConfiguration | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.name !== "vitehub.agent.configured") continue;
    const configuration = record(entry.attributes?.["vitehub.agent.configuration"]);
    if (configuration) return invocationConfiguration(configuration);
  }
}

function agentsLocation(invocation?: string) {
  const name = resolveConsoleRouteName(route.name, "vitehub-console-agents");
  return { name, query: { ...keptSessionQuery({ closeDetails: !invocation }), invocation } };
}

async function selectInvocation(
  invocation: Pick<AgentInvocationListItem, "agent" | "id" | "origin">,
): Promise<void> {
  const agentName = invocation.origin === "otlp" ? routableAgentName(invocation.agent) : invocation.agent?.trim() || selectedAgentName.value;
  if (!agentName && invocation.origin !== "otlp") return;
  sessionsOpen.value = false;
  if (!agentName) {
    await router.push(agentsLocation(invocation.id));
    return;
  }
  newChatAgentName.value = undefined;
  updateSelectedAgentName(agentName);
  await router.push({
    name: resolveConsoleRouteName(route.name, "vitehub-console-invocation"),
    params: { agent: encodeAgentRouteParam(agentName), invocation: invocation.id },
    query: keptSessionQuery(),
  });
}

async function selectStartedInvocation(invocation: { agent: string; id: string }): Promise<void> {
  await selectInvocation(invocation);
  scheduleInvocationListRefresh();
}

async function removeDeletedInvocation(id: string): Promise<void> {
  const agentName = selectedAgentName.value;
  const selected = selectedInvocationId.value === id || routeInvocation.value === id;
  await deletedInvocations.remove(id, {
    clearSelection() {
      if (selected) {
        selectedInvocationId.value = undefined;
        closeDetails();
      }
    },
    async navigate() {
      if (selected && !agentName) await router.replace(agentsLocation());
      if (selected && agentName) {
        await router.replace({
          name: resolveConsoleRouteName(route.name, "vitehub-console-agent"),
          params: { agent: encodeAgentRouteParam(agentName) },
          query: keptSessionQuery({ closeDetails: true }),
        });
      }
    },
    removeFromList() {
      list.invocations.value = deletedInvocations.exclude(list.invocations.value);
    },
    refresh: () => list.refresh().catch(() => undefined),
  });
}

async function startNewChat(): Promise<void> {
  const agentName = newChatTargetName.value;
  if (!agentName) return;
  sessionsOpen.value = false;
  newChatAgentName.value = agentName;
  selectedInvocationId.value = undefined;
  closeDetails();
  await router.push({
    name: resolveConsoleRouteName(route.name, "vitehub-console-agent"),
    params: { agent: encodeAgentRouteParam(agentName) },
    query: { ...keptSessionQuery({ closeDetails: true }), scope: sessionScope.value === "" ? undefined : sessionScopeQuery.value },
  });
  updateSelectedAgentName(agentName);
  await nextTick();
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Test this Agent"]')?.focus();
}

async function selectAgent(name: string): Promise<void> {
  if (name === sessionScope.value && name === selectedAgentName.value) return;
  newChatAgentName.value = undefined;
  updateSelectedAgentName(name);
  selectedInvocationId.value = undefined;
  selectedCapabilityId.value = undefined;
  selectedTriggeredBy.value = undefined;
  selectedOrigin.value = undefined;
  await router.push({
    name: resolveConsoleRouteName(route.name, "vitehub-console-agent"),
    params: { agent: encodeAgentRouteParam(name) },
  });
}

async function applySessionFilters(): Promise<void> {
  newChatAgentName.value = undefined;
  selectedInvocationId.value = undefined;
  closeDetails();
  await refreshCapabilityFilteredInvocations({
    navigate: () =>
      selectedAgentName.value
        ? router.replace({
            name: resolveConsoleRouteName(route.name, "vitehub-console-agent"),
            params: { agent: encodeAgentRouteParam(selectedAgentName.value) },
            query: keptSessionQuery({ closeDetails: true }),
          })
        : router.replace(agentsLocation()),
    refresh: () => list.refresh(),
  });
}

const updateSessionFilters = createSessionFilterHandler(
  { capability: selectedCapabilityId, triggeredBy: selectedTriggeredBy, origin: selectedOrigin },
  () => sessionFilterGroups.value,
  applySessionFilters,
);

function toggleAgentList(): void {
  agentListOpen.value = !agentListOpen.value;
  rememberConsoleAgentListOpen(agentListOpen.value);
}

function clearSessionSearchAndFilters(): void {
  sessionSearch.value = "";
  resetSessionFilters();
}

function resetSessionFilters(): void {
  if (!activeFilterCount.value) return;
  selectedCapabilityId.value = undefined;
  selectedTriggeredBy.value = undefined;
  selectedOrigin.value = undefined;
  void applySessionFilters();
}

function loadMoreSessions(): void {
  if (!list.cursor.value || list.isLoadingMore.value || list.loadMoreError.value) return;
  void list.loadMore();
}

watch(
  () => [invocationItems.value.length, list.cursor.value, list.isLoading.value, list.isLoadingMore.value] as const,
  ([count, cursor, loading, loadingMore]) => {
    if (!count && cursor && !loading && !loadingMore) loadMoreSessions();
  },
);

function clearAgentsRetry(): void {
  if (agentsRetry) clearTimeout(agentsRetry);
  agentsRetry = undefined;
}

function scheduleAgentsRetry(): void {
  clearAgentsRetry();
  if (!pageVisible.value) return;
  agentsRetry = setTimeout(() => {
    agentsRetry = undefined;
    if (pageVisible.value && agentsError.value) void loadAgents();
  }, 5_000);
}

async function loadAgents(): Promise<void> {
  clearAgentsRetry();
  agentsRequest?.abort();
  const controller = new AbortController();
  agentsRequest = controller;
  agentsLoading.value = true;
  try {
    const value = record(await requestConsole(props.agentsBase, { signal: controller.signal }));
    const catalog = resolveConsoleAgentCatalog(value);
    if (agentsRequest === controller) {
      agentNames.value = catalog.agents;
      historicalAgentNames.value = catalog.historicalAgents;
      agentRunners.value = catalog.runners;
      const invocation = record(value?.invocation);
      agentInvocationOptions.value = Object.fromEntries(
        agentNames.value.flatMap((name) => {
          const options = record(resolveConsoleAgentInvocationOptions(invocation, name));
          if (!options) return [];
          const profiles = Array.isArray(options.profiles)
            ? options.profiles.flatMap((value) => {
                const profile = record(value);
                const id = stringValue(profile?.id)?.trim();
                if (!id) return [];
                const label = stringValue(profile?.label)?.trim();
                const resolved: ConsoleAgentProfile = { id };
                if (label) resolved.label = label;
                return [resolved];
              })
            : [];
          return [[name, { profiles }] as const];
        }),
      );
      agentsError.value = undefined;
    }
  } catch (error) {
    if (error instanceof Object && "name" in error && error.name === "AbortError") return;
    if (agentsRequest === controller) {
      agentsError.value = error;
      if (isRetryableConsoleRequestError(error)) scheduleAgentsRetry();
    }
  } finally {
    if (agentsRequest === controller) {
      agentsRequest = undefined;
      agentsLoading.value = false;
    }
  }
}

function updateSelectedAgentName(name: string, preserveInvocationList = false): void {
  selectAgentName(name, preserveInvocationList);
}

function scheduleInvocationListRefresh(): void {
  if (invocationListRefreshQueued) return;
  invocationListRefreshQueued = true;
  void nextTick(() => {
    invocationListRefreshQueued = false;
    if (pageVisible.value && !isUsageRoute.value) void list.refresh();
  });
}

async function refresh(): Promise<void> {
  refreshCount++;
  refreshing.value = true;
  try {
    const agents = loadAgents();
    await Promise.all([
      agents,
      isUsageRoute.value ? Promise.resolve() : list.refresh(),
      selectedInvocationId.value ? detail.refresh() : Promise.resolve(),
    ]);
  } finally {
    refreshCount--;
    refreshing.value = refreshCount > 0;
  }
}

function inspectSession(target: "agent" | "workspace", path?: string): void {
  const view = target === "agent" ? "details" : "workspace";
  inspectorTab.value = view;
  if (!inspectorOpenViews.value.includes(view)) {
    inspectorOpenViews.value = [...inspectorOpenViews.value, view];
  }
  if (view === "workspace" && path) {
    if (!inspectorOpenPaths.value.includes(path)) inspectorOpenPaths.value = [...inspectorOpenPaths.value, path];
    inspectorSelectedPath.value = path;
    inspectorActiveSurface.value = `file:${path}`;
  } else {
    inspectorSelectedPath.value = undefined;
    inspectorActiveSurface.value = `view:${view}`;
  }
  detailsOpen.value = true;
}

function updateDesktop(event?: MediaQueryListEvent): void {
  isDesktop.value = event?.matches ?? media?.matches ?? false;
}

function syncClock(): void {
  if (clock) clearInterval(clock);
  clock = undefined;
  if (!pageVisible.value) return;
  nowMs.value = Date.now();
  clock = setInterval(() => {
    nowMs.value = Date.now();
  }, 60_000);
}

function updatePageVisibility(): void {
  const wasVisible = pageVisible.value;
  pageVisible.value = !document.hidden && document.visibilityState !== "hidden";
  syncClock();
  if (!pageVisible.value) clearAgentsRetry();
  if (!wasVisible && pageVisible.value) void refresh();
}

watch(
  [routeInvocation, routeAgent, firstMatchingInvocation, selectedAgentName, isUsageRoute],
  async (
    [requestedInvocation, requestedAgent, firstInvocation, agentName, usageRoute],
  ) => {
    if (requestedInvocation && deletedInvocations.has(requestedInvocation)) {
      selectedInvocationId.value = undefined;
      return;
    }
    if (usageRoute) {
      newChatAgentName.value = undefined;
      initialBootstrapPending.value = false;
      selectedInvocationId.value = undefined;
      return;
    }
    if (requestedInvocation) newChatAgentName.value = undefined;
    if (requestedInvocation || requestedAgent) {
      initialBootstrapPending.value = false;
    }
    if (unscopedInvocation.value) {
      selectedAgentName.value = undefined;
      selectedInvocationId.value = unscopedInvocation.value;
      return;
    }
    if (!requestedInvocation && !sessionScope.value && !newChatAgentName.value) {
      if (!firstInvocation) {
        selectedInvocationId.value = undefined;
        return;
      }
      if (!firstInvocation.agentName) {
        if (firstInvocation.origin === "otlp") await router.replace(agentsLocation(firstInvocation.id));
        initialBootstrapPending.value = false;
        return;
      }
      selectedInvocationId.value = firstInvocation.id;
      try {
        await router.replace({
          name: resolveConsoleRouteName(route.name, "vitehub-console-invocation"),
          params: {
            agent: encodeAgentRouteParam(firstInvocation.agentName),
            invocation: firstInvocation.id,
          },
          query: currentSessionQuery(),
        });
      } finally {
        initialBootstrapPending.value = false;
      }
      return;
    }
    if (!requestedInvocation && requestedAgent && requestedAgent === newChatAgentName.value) {
      selectedInvocationId.value = undefined;
      return;
    }
    const agentRouteReady = !requestedAgent || requestedAgent === agentName;
    selectedInvocationId.value =
      requestedInvocation || (agentRouteReady ? firstInvocation?.id : undefined);
    if (!requestedInvocation && firstInvocation?.id && agentName && agentRouteReady) {
      await router.replace({
        name: resolveConsoleRouteName(route.name, "vitehub-console-invocation"),
        params: {
          agent: encodeAgentRouteParam(agentName),
          invocation: firstInvocation.id,
        },
        query: currentSessionQuery(),
      });
    }
  },
  { immediate: true },
);

watch(
  [routeAgent, bootstrapNames, isUsageRoute, initialBootstrapPending, routeInvocation],
  async ([requestedAgent, names, usageRoute, bootstrapPending, invocationId]) => {
    if (usageRoute) return;
    if (requestedAgent && invocationId) {
      updateSelectedAgentName(requestedAgent);
      return;
    }
    if (!names.length) return;
    if (!requestedAgent && bootstrapPending) return;
    const currentAgent = selectedAgentName.value;
    const agentName =
      requestedAgent && names.includes(requestedAgent)
        ? requestedAgent
        : currentAgent && names.includes(currentAgent)
          ? currentAgent
          : names[0];
    updateSelectedAgentName(agentName);
    if (requestedAgent !== agentName) {
      await router.replace({
        name: resolveConsoleRouteName(route.name, "vitehub-console-agent"),
        params: { agent: encodeAgentRouteParam(agentName) },
        query: currentSessionQuery(),
      });
    }
  },
  { immediate: true },
);

watch([() => list.isLoading.value, () => list.error.value], ([loading, error]) => {
  if (
    initialBootstrapPending.value &&
    !loading &&
    (Boolean(error) || list.invocations.value.length === 0)
  ) {
    initialBootstrapPending.value = false;
  }
});

watch(
  [selectedAgentName, () => detail.invocation.value, isUsageRoute],
  async ([agentName, invocation, usageRoute]) => {
    if (usageRoute || !agentName || !invocation || invocation.id !== selectedInvocationId.value) return;
    if (routeAgent.value !== agentName || routeInvocation.value !== invocation.id) return;
    if (invocation.agentName === agentName) return;
    if (invocation.origin === "otlp") {
      const target = routableAgentName(invocation.agentName);
      if (!target) {
        await router.replace(agentsLocation(invocation.id));
        return;
      }
      await router.replace({
        name: resolveConsoleRouteName(route.name, "vitehub-console-invocation"),
        params: { agent: encodeAgentRouteParam(target), invocation: invocation.id },
        query: route.query,
      });
      return;
    }
    selectedInvocationId.value = undefined;
    await router.replace({
      name: resolveConsoleRouteName(route.name, "vitehub-console-agent"),
      params: { agent: encodeAgentRouteParam(agentName) },
      query: keptSessionQuery({ closeDetails: true }),
    });
  },
);

watch(selectedInvocationId, () => {
  selectedActivityId.value = undefined;
  selectedDetailStatus.value = undefined;
  const identity = selectedInvocationId.value
    ? `${props.apiBase}/${selectedInvocationId.value}`
    : undefined;
  if (identity !== inspectorWorkspaceIdentity.value) {
    inspectorOpenPaths.value = inspectorSelectedPath.value ? [inspectorSelectedPath.value] : [];
    inspectorWorkspaceIdentity.value = identity;
  }
});

watch(
  [() => detail.invocation.value?.id, () => detail.invocation.value?.status],
  ([id, status]) => {
    selectedDetailStatus.value = id && status ? { id, status, origin: detail.invocation.value?.origin } : undefined;
  },
);

watch(
  isUsageRoute,
  (usageRoute) => {
    rememberConsoleSection(usageRoute ? "usage" : "agents");
    if (!usageRoute) {
      if (!selectedAgentName.value) initialBootstrapPending.value = true;
      if (!list.isLoading.value && list.invocations.value.length === 0) {
        scheduleInvocationListRefresh();
      }
    }
  },
  { immediate: true },
);

watch(
  sessionScope,
  () => {
    if (filterOpen.value || selectedCapabilityId.value || selectedTriggeredBy.value) void loadCapabilityIds();
  },
  { immediate: true },
);

watch(filterOpen, (open) => {
  if (open) void loadCapabilityIds();
});

if (pageVisible.value) void loadAgents();

onMounted(() => {
  media = window.matchMedia("(min-width: 981px)");
  updateDesktop();
  media.addEventListener("change", updateDesktop);
  document.addEventListener("visibilitychange", updatePageVisibility);
  updatePageVisibility();
});

onBeforeUnmount(() => {
  agentsRequest?.abort();
  capabilityIdsRequest?.abort();
  clearAgentsRetry();
  if (clock) clearInterval(clock);
  media?.removeEventListener("change", updateDesktop);
  document.removeEventListener("visibilitychange", updatePageVisibility);
});
</script>

<template>
    <ConsoleDashboardSidebar
      v-if="!isUsageRoute"
      id="agent-sessions"
      class="vitehub-console__sessions"
      breakpoint="md"
      v-model:open="sessionsOpen"
      :default-size="16"
      :min-size="13"
      :max-size="26"
      header-class="flex h-(--ui-header-height) shrink-0 items-center gap-1.5 p-0"
      resizable
    >
      <template #header>
        <div class="vitehub-console__panel-title mx-2 min-w-0 flex-1">
          <span class="min-w-0 flex-1 truncate">Agents</span>
          <ConsoleTooltip v-if="newChatTargetName" text="New chat">
            <Button
              aria-label="New chat"
              data-variant="ghost"
              data-size="xs"
              data-square
              @click="startNewChat"
            >
              <Icon name="i-lucide-square-pen" data-slot="leadingIcon" />
            </Button>
          </ConsoleTooltip>
          <ConsolePopover
            v-if="!sessionsPanelError"
            v-model:open="filterOpen"
            content-class="w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden p-0"
            align="end"
            :collision-padding="12"
          >
            <!-- A dot on the funnel marks active filters; the Sessions label says how many. -->
            <Button
              :aria-label="activeFilterCount ? `Filter sessions, ${activeFilterCount} active` : 'Filter sessions'"
              data-variant="ghost"
              data-size="xs"
              data-square
            >
              <span class="relative inline-flex shrink-0 items-center justify-center">
                <Icon name="i-lucide-funnel" class="size-4" />
                <span
                  v-if="activeFilterCount > 0"
                  aria-hidden="true"
                  class="absolute top-0 right-0 h-[7px] min-w-[7px] translate-x-1/2 -translate-y-1/2 rounded-full bg-inverted ring ring-bg"
                />
              </span>
            </Button>
            <template #content>
              <!-- A select panel like GitHub's filters: search, then one checked value per group. -->
              <div class="flex h-10 items-center gap-2 border-b border-default ps-3 pe-1.5">
                <p class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">Filter sessions</p>
                <Button
                  v-if="activeFilterCount"
                  data-variant="ghost"
                  data-size="xs"
                  @click="resetSessionFilters"
                >
                  <span data-slot="label">Clear</span>
                </Button>
              </div>
              <div
                v-if="capabilitiesLoading"
                class="grid gap-1 p-2"
                aria-label="Loading session filters"
                role="status"
              >
                <div v-for="index in 4" :key="index" data-slot="skeleton" aria-hidden="true" class="h-7" />
              </div>
              <div v-else-if="capabilitiesError" class="p-2">
                <ConsoleState compact :error="capabilitiesError" title="Could not load session filters" :retry="loadCapabilityIds" />
              </div>
              <ConsoleEmpty
                v-else-if="!sessionFilterGroups.length"
                variant="naked"
                size="xs"
                icon="i-lucide-list-filter"
                title="No filter values yet"
                description="Sessions record their Capabilities and who triggered them."
               />
              <ConsoleCommandList
                v-else
                :groups="sessionFilterGroups"
                :model-value="selectedSessionFilterIds"
                label="Filter values"
                placeholder="Filter values…"
                content-class="max-h-72"
                @update:model-value="updateSessionFilters"
              />
            </template>
          </ConsolePopover>
        </div>
      </template>

      <template #default>
        <!-- A failure that covers the whole panel shows once, in the main area. -->
        <template v-if="!sessionsPanelError">
        <div v-if="!connectionUnavailable && agentsError" class="px-2 pb-3">
          <ConsoleState compact :error="agentsError" title="Could not load Agents" :retry="loadAgents" />
        </div>
        <section v-if="hasMultipleAgents" class="vitehub-console__agents shrink-0 px-1.5 pb-2">
          <h2 class="m-0">
            <Button
              class="vitehub-console__section-toggle w-full justify-center"
              data-focus-inset
              aria-controls="vitehub-console-agent-list"
              :aria-expanded="agentListOpen"
              data-variant="ghost"
              data-size="xs"
              @click="toggleAgentList"
            >
              <span>Agents</span>
              <span class="vitehub-console__section-count">{{ agentNames.length }}</span>
              <Icon name="i-lucide-chevron-right" data-slot="trailingIcon" class="ms-auto" />
            </Button>
          </h2>
          <ul
            v-show="agentListOpen"
            id="vitehub-console-agent-list"
            class="grid max-h-48 gap-px overflow-y-auto"
            aria-label="Agents"
          >
            <li v-for="name in agentRows.visible" :key="name">
              <button
                type="button"
                class="vitehub-console__agent-row"
                data-focus-inset
                :aria-current="name === selectedAgentName ? 'true' : undefined"
                :title="name"
                @click="selectAgent(name)"
              >
                <span class="vitehub-console__agent-dot" aria-hidden="true" />
                <span class="min-w-0 flex-1 truncate">{{ name }}</span>
              </button>
            </li>
            <li v-if="agentRows.hidden">
              <button
                type="button"
                class="vitehub-console__agent-row vitehub-console__agent-more"
                data-focus-inset
                @click="showAllAgents = true"
              >
                <span class="vitehub-console__agent-dot invisible" aria-hidden="true" />
                <span>Show {{ agentRows.hidden }} more</span>
              </button>
            </li>
          </ul>
        </section>
        <h2 v-if="!connectionUnavailable || invocationItems.length" class="vitehub-console__section-label vitehub-console__sessions-label m-0 shrink-0">
          <span>Sessions</span>
          <button v-if="sessionScope !== undefined" type="button" class="vitehub-console__sessions-agent" title="Show all agents" @click="router.push({ query: { ...route.query, scope: 'all' } })">{{ sessionScope || 'Unknown agent' }} ×</button>
          <span v-else class="vitehub-console__sessions-agent">All agents</span>
          <span v-if="activeFilterCount" class="vitehub-console__section-count">{{
            activeFilterCount === 1 ? "1 filter" : `${activeFilterCount} filters`
          }}</span>
        </h2>
        <div v-if="list.invocations.value.length || sessionSearch" class="shrink-0 px-2 pb-1.5">
          <ConsoleInput
            v-model="sessionSearch"
            class="w-full"
            icon="i-lucide-search"
            placeholder="Search sessions…"
            aria-label="Search sessions by title or ID"
          />
        </div>
        <div
          v-if="(!connectionUnavailable && list.error.value) || list.loadMoreError.value"
          class="px-2"
        >
          <ConsoleState
            compact
            :error="(!connectionUnavailable && list.error.value) || list.loadMoreError.value"
            title="Could not load sessions"
            :retry="!connectionUnavailable && list.error.value ? list.refresh : undefined"
          />
          <Button
            v-if="list.cursor.value && list.loadMoreError.value"
            class="mt-2"
            data-variant="outline"
            data-size="sm"
            :disabled="list.isLoadingMore.value"
            :aria-busy="list.isLoadingMore.value || undefined"
            @click="list.loadMore"
          >
            <Icon v-if="list.isLoadingMore.value" name="i-lucide-loader-circle" data-slot="spinner" />
            <span data-slot="label">Retry loading older sessions</span>
          </Button>
        </div>
        <div
          v-if="!connectionUnavailable && (agentsLoading || list.isLoading.value || (list.cursor.value && !list.loadMoreError.value)) && !invocationItems.length"
          class="grid gap-1 px-2"
          aria-label="Loading sessions"
          role="status"
        >
          <div
            class="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 gap-y-2 rounded-md px-2 py-2.5"
          >
            <div data-slot="skeleton" aria-hidden="true" class="mt-0.5 size-4" />
            <div class="grid min-w-0 gap-2">
              <div class="flex items-center justify-between gap-3">
                <div data-slot="skeleton" aria-hidden="true" class="h-3 w-16" />
                <div data-slot="skeleton" aria-hidden="true" class="h-3 w-14" />
              </div>
              <div data-slot="skeleton" aria-hidden="true" class="h-4 w-full" />
              <div data-slot="skeleton" aria-hidden="true" class="h-3 w-2/3" />
            </div>
          </div>
        </div>
        <AgentInvocationList
          v-if="
            (!list.isLoading.value || invocationItems.length) &&
            (!list.error.value || invocationItems.length) &&
            (!list.cursor.value || invocationItems.length)
          "
          class="vitehub-console__session-list min-h-0 flex-1 px-1.5 pb-3"
          :continuation-key="list.cursor.value"
          :has-more="Boolean(list.cursor.value)"
          :items="invocationItems"
          :loading="list.isLoading.value || list.isLoadingMore.value"
          group-by="recency"
          :now="nowMs"
          :selected-id="selectedInvocationId"
          @end-reached="loadMoreSessions"
          @select="selectInvocation($event)"
        >
          <template #loading />
          <template #footer>
            <div v-if="list.cursor.value && invocationItems.length" class="flex justify-center px-2 py-3">
              <Button
                data-variant="ghost"
                data-size="xs"
                :disabled="list.isLoadingMore.value"
                :aria-busy="list.isLoadingMore.value || undefined"
                @click="loadMoreSessions"
              >
                <Icon v-if="list.isLoadingMore.value" name="i-lucide-loader-circle" data-slot="spinner" />
                <span data-slot="label">Load older sessions</span>
              </Button>
            </div>
          </template>
          <template #empty
            ><ConsoleEmpty
              v-if="activeFilterCount || sessionSearch.trim()"
              class="px-4"
              icon="i-lucide-message-square-more"
              title="No matching sessions"
              :actions="[{ label: 'Clear filters', onClick: clearSessionSearchAndFilters }]"
             /><ConsoleState
              v-else-if="!needsFirstAgent"
              section="agents"
              icon="i-lucide-message-square-more"
              title="No sessions yet"
              description="Invoke an Agent from your app or from this Console. Its session appears here."
          /></template>
        </AgentInvocationList>
        </template>
      </template>

    </ConsoleDashboardSidebar>

    <ConsoleSearch
      :actions="searchActions"
      :agent-names="agentNames"
      :historical-agent-names="historicalAgentNames"
      :agents-base="agentsBase"
      :definitions-base="definitionsBase"
      :kv-base="kvBase"
      :search-base="searchBase"
      :sections-base="sectionsBase"
    />

    <ConsoleUsage v-if="isUsageRoute" :base="usageBase" @open-sessions="openSessionsFromUsage" />

    <ConsoleDashboardPanel
      v-else
      id="chat-session"
      class="vitehub-console__session-panel"
    >
      <template #body>
        <!-- No live region here: the thread is a log, and the connection state is an alert. A polite region around both made screen readers read the session again after each update. -->
        <div class="flex h-full min-h-0 w-full flex-col overflow-hidden">
          <ConsoleConnectionState
            v-if="connectionUnavailable"
            :compact="Boolean(invocationView)"
            :retrying="refreshing"
            @retry="refresh"
            @open-sessions="sessionsOpen = true"
          />
          <div v-if="!connectionUnavailable || invocationView" class="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
            <ConsoleSessionNavbar
              v-if="!(isDesktop && selectedInvocationId)"
              :cost="selectedCost"
              :details-open="detailsOpen"
              :external-url="selectedExternalUrl"
              :has-display="Boolean(selectedDisplay)"
              :has-selection="Boolean(selectedInvocationId)"
              :loading="refreshing"
              :refreshable="selectedRefreshable"
              :project="hasMultipleAgents ? selectedProject : ''"
              :title="selectedTitle"
              :tokens="selectedTokens"
              @open-sessions="sessionsOpen = true"
              @refresh="refresh"
              @toggle-details="toggleDetails"
            >
              <template v-if="selectedActions || selectedCancel" #actions>
                <ConsoleSessionActions
                  v-if="selectedActions"
                  v-bind="selectedActions"
                  :agents-base="agentsBase"
                  :api-base="apiBase"
                  @deleted="removeDeletedInvocation"
                  @started="selectStartedInvocation"
                />
                <ConsoleSessionCancel
                  v-if="selectedCancel"
                  v-bind="selectedCancel"
                  :api-base="apiBase"
                  @cancelled="refresh"
                />
              </template>
            </ConsoleSessionNavbar>
          <!-- A selected session on a wide screen is one AgentSession: the header, the timeline, a details card, and a
               right panel of Workspace, Changes, Trace and Details. Its toggles keep their place when the panel opens. -->
          <ConsoleAgentSession
            v-if="isDesktop && selectedInvocationId"
            v-model:tab="inspectorTab"
            v-model:details="detailsView"
            v-model:selected-path="inspectorSelectedPath"
            class="min-h-0 flex-1"
            :invocation="invocationView"
            :loading="detail.isLoading.value || initialSessionLoading"
            :error="connectionUnavailable ? undefined : detail.error.value"
            :title="selectedTitle"
            :project="hasMultipleAgents ? selectedProject : ''"
            :workspace-base="apiBase"
            :selected-activity-id="selectedActivityId"
            @focus-activity="selectActivity"
            @refresh="refresh"
          >
            <template #actions>
              <ConsoleTooltip v-if="selectedExternalUrl" text="Open related page">
                <a data-slot="button" aria-label="Open related page" data-variant="ghost" data-size="xs" data-square :href="selectedExternalUrl" target="_blank" rel="noopener noreferrer"><Icon name="i-lucide-external-link" data-slot="leadingIcon" /></a>
              </ConsoleTooltip>
              <ConsoleSessionActions
                v-if="selectedActions"
                v-bind="selectedActions"
                :agents-base="agentsBase"
                :api-base="apiBase"
                @deleted="removeDeletedInvocation"
                @started="selectStartedInvocation"
              />
              <ConsoleSessionCancel
                v-if="selectedCancel"
                v-bind="selectedCancel"
                :api-base="apiBase"
                @cancelled="refresh"
              />
              <ConsoleTooltip v-if="selectedRefreshable" text="Refresh session">
                <Button aria-label="Refresh session" data-variant="ghost" data-size="xs" data-square :disabled="refreshing" :aria-busy="refreshing || undefined" @click="refresh"><Icon v-if="refreshing" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
              </ConsoleTooltip>
            </template>
          </ConsoleAgentSession>
          <div v-else class="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ConsoleSessionLoading v-if="initialSessionLoading" class="min-h-0 flex-1" />
            <ConsoleState
              v-else-if="!selectedInvocationId && sessionsPanelError"
              :error="sessionsPanelError"
              :title="sessionsSignInError ? 'Sign in to see Agent sessions' : 'Could not load Agents or sessions'"
              :retry="refresh"
            />
            <ConsoleState
              v-else-if="!selectedInvocationId && needsFirstAgent"
              icon="i-vitehub-agent"
              title="Add your first Agent"
              description="Create `server/agents/greeting.ts` to try a local Agent without a model key."
              :prompt="consoleEmptyPrompt('agents')"
              :docs="consoleEmptyDocs('agents')"
            />
            <ConsoleState
              v-else-if="!selectedInvocationId && selectedAgentRunner"
              icon="i-lucide-server"
              :title="`${selectedAgentName} runs on ${selectedAgentRunner}`"
              description="This Agent runs on another machine, which sends its sessions here. Start it from a Schedule on that machine."
            />
            <div v-else-if="!selectedInvocationId" class="min-h-0 flex-1" />
            <ConsoleState
              v-else-if="detail.error.value && !invocationView"
              :error="detail.error.value"
              title="Could not load this session"
              :retry="refresh"
            />
            <ConsoleSessionLoading
              v-else-if="detail.isLoading.value && !invocationView"
              class="min-h-0 flex-1"
            />
            <div v-else-if="invocationView" class="flex min-h-0 flex-1 flex-col">
              <div v-if="!connectionUnavailable && detail.error.value" class="m-3 shrink-0">
                <ConsoleState compact :error="detail.error.value" title="Could not refresh this session" :retry="refresh" />
              </div>
              <AgentInvocation
                :header="false"
                :invocation="invocationView"
                :selected-activity-id="selectedActivityId"
                :workspace-inspectable="true"
                class="min-h-0 flex-1"
                @inspect="inspectSession"
              />
            </div>
            <ConsoleInvocationComposer
              v-if="selectedAgentName && selectedAgentInvocation && !selectedInvocationId && !sessionsPanelError"
              :agent="selectedAgentName"
              :base="agentsBase"
              :profiles="selectedAgentInvocation.profiles"
              @started="selectStartedInvocation"
            />
            <ConsoleDialog
              v-if="!isDesktop && invocationView"
              v-model:open="detailsOpen"
              sheet
              title="Session details"
              :ui="{ content: 'max-w-sm sm:max-w-md' }"
            >
              <template #content>
                <ConsoleSessionInspector
                :workspace-base="apiBase"
                  :invocation="invocationView"
                  :maximizable="false"
                  v-model:tab="inspectorTab"
                  v-model:active-surface="inspectorActiveSurface"
                  v-model:open-views="inspectorOpenViews"
                  v-model:open-paths="inspectorOpenPaths"
                  v-model:selected-path="inspectorSelectedPath"
                  class="h-full"
                  @close="closeDetails"
                  @focus-activity="selectActivity"
                />
              </template>
            </ConsoleDialog>
          </div>
          </div>
        </div>
      </template>
    </ConsoleDashboardPanel>
</template>

<style>
.vitehub-console {
  height: 100dvh;
  min-height: 0;
  overflow: hidden;
}

.vitehub-console,
.vitehub-console :where(*) {
  scrollbar-gutter: auto !important;
  scrollbar-width: none;
}

.vitehub-console::-webkit-scrollbar,
.vitehub-console :where(*)::-webkit-scrollbar {
  display: none;
  height: 0;
  width: 0;
}

.vitehub-console [data-slot="invocation"],
.vitehub-console [data-slot="invocation-inspector"] {
  height: 100%;
  width: 100%;
}

.vitehub-console [data-slot="invocation-inspector"] {
  border-inline-start: 0;
}

.vitehub-console__sessions[data-slot="root"] {
  background: var(--ui-bg-muted);
  border-inline-end: 1px solid var(--border);
}

.vitehub-console__sessions [data-slot="header"] {
  min-height: 2.75rem;
}

/* Section labels are quiet sentence-case text with a count, like the labels on onmax.me. */
.vitehub-console__section-label {
  align-items: center;
  color: var(--ui-text-dimmed);
  display: flex;
  font-size: 0.75rem;
  font-weight: 400;
  gap: 0.375rem;
  height: 1.75rem;
  min-width: 0;
  padding-inline: 0.625rem;
  width: 100%;
}

.vitehub-console__section-toggle {
  justify-content: flex-start;
}

/* The chevron turns with the disclosure effect of the motion layer. */
.vitehub-console__section-toggle[aria-expanded="true"] [data-slot="trailingIcon"] {
  transform: rotate(90deg);
}

.vitehub-console__section-count {
  color: var(--ui-text-dimmed);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
  text-transform: none;
}

.vitehub-console__sessions-label {
  padding-inline: 1rem 1rem;
}

.vitehub-console__sessions-agent {
  color: var(--ui-text-dimmed);
  flex: 1;
  letter-spacing: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  text-transform: none;
  white-space: nowrap;
}

.vitehub-console__agent-row {
  align-items: center;
  border-radius: 0.375rem;
  color: var(--ui-text-toned);
  cursor: pointer;
  display: flex;
  font-size: 0.8125rem;
  gap: 0.625rem;
  height: 1.875rem;
  padding-inline: 0.625rem;
  text-align: start;
  width: 100%;
}

/* Agent rows are a list of rows, like the section rows of the frame: they change at once, without a transition. */
.vitehub-console__agent-row:hover {
  background: var(--muted);
  color: var(--foreground);
}

.vitehub-console__agent-row[aria-current="true"] {
  background: var(--ui-bg-accented);
  color: var(--foreground);
}

.vitehub-console__agent-dot {
  background: var(--ui-text-dimmed);
  border-radius: 9999px;
  flex: none;
  height: 0.375rem;
  opacity: 0.7;
  width: 0.375rem;
}

[aria-current="true"] > .vitehub-console__agent-dot {
  background: var(--primary);
  opacity: 1;
}

.vitehub-console__agent-more {
  color: var(--muted-foreground);
  font-size: 0.75rem;
}

/* Recency headings sit under the Sessions label and use the same sentence case. */
.vitehub-console__session-list .vh-invocation-list__group-heading {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  font-weight: 500;
  letter-spacing: 0;
  min-height: 1.5rem;
  padding: 0.5rem 0.625rem 0.125rem;
  text-transform: none;
}

.vitehub-console__session-list .vh-invocation-list__groups {
  gap: 0.375rem;
}

.vitehub-console__sessions .vh-invocation-list__item[aria-current="true"] {
  background: var(--ui-bg-accented);
}

.vitehub-console__session-panel > [data-slot="body"] {
  gap: 0 !important;
  padding: 0 !important;
}

.vitehub-console__session-navbar {
  background: var(--background) !important;
  height: 2.75rem !important;
  min-height: 2.75rem !important;
  overflow: visible !important;
  padding: 0 1.25rem !important;
  position: relative;
  z-index: 10;
}

.vitehub-console__session-navbar svg,
.session-inspector__header svg {
  opacity: 0.8;
}

.vitehub-console__session-navbar::after {
  background: linear-gradient(to bottom, var(--background), transparent);
  content: "";
  height: 0.75rem;
  inset: 100% 0 auto;
  pointer-events: none;
  position: absolute;
}

.vitehub-console .vh-invocation-thread__content {
  max-width: 48rem;
}
</style>
