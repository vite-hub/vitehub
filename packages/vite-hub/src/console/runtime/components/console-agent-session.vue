<script setup lang="ts">
import {
  AgentSession,
  AgentSessionDetailsRow,
  AgentSessionDetailsSection,
  type AgentSessionSurface,
  AgentSessionTitle,
} from "@vite-hub/ui";
import { computed, defineAsyncComponent, type FunctionalComponent, h, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { consoleConnectionLocation } from "../console-route";
import ConsoleAlert from "./console-alert.vue";
import ConsoleIcon from "./console-icon.vue";
import { AgentInvocation, invocationActivities, type AgentInvocationView } from "./invocation";
import ConsoleSessionCopyLink from "./console-session-copy-link.vue";
import ConsoleSessionLoading from "./console-session-loading.vue";
import { inspectorView } from "./invocation/session-views";
import ConsoleState from "./console-state.vue";
import { invocationBrand, invocationBrandMark, invocationModelMaker, invocationModelName } from "./invocation/internal/invocation-brand";

const ConsolePageChanges = defineAsyncComponent({ ...inspectorView, loader: () => import("./console-page-changes.vue") });
const ConsoleSessionInspector = defineAsyncComponent({ ...inspectorView, loader: () => import("./console-session-inspector.vue") });

type SurfaceId = "workspace" | "diff" | "trace" | "capabilities" | "details";

const props = defineProps<{
  invocation?: AgentInvocationView;
  loading: boolean;
  error?: unknown;
  title: string;
  project?: string;
  workspaceBase?: string;
  selectedActivityId?: string;
}>();
const emit = defineEmits<{ focusActivity: [activityId: string]; refresh: [] }>();
const selectedPath = defineModel<string | undefined>("selectedPath");
const tab = defineModel<SurfaceId>("tab", { default: "details" });
const details = defineModel<"closed" | "open" | "max">("details", { default: "closed" });
const launcherOpen = ref(false);
const pageOpen = ref(false);
const surface = computed(() => launcherOpen.value ? null : pageOpen.value ? "page" : tab.value);
watch([tab, details], () => { launcherOpen.value = false; });
watch(tab, () => { pageOpen.value = false; });
watch(() => props.invocation?.id, () => { pageOpen.value = false; });
const panelOpen = computed({
  get: () => details.value !== "closed",
  set: (open: boolean) => { details.value = open ? details.value === "max" ? "max" : "open" : "closed"; },
});
const maximized = computed({
  get: () => details.value === "max",
  set: (value: boolean) => { details.value = value ? "max" : details.value === "closed" ? "closed" : "open"; },
});
function selectSurface(id: string | null) {
  if (id === null) launcherOpen.value = true;
  else if (id === "page" && surfaces.value.some(surface => surface.id === "page")) {
    launcherOpen.value = false;
    pageOpen.value = true;
  }
  else if (surfaces.value.some(surface => surface.id === id)) {
    launcherOpen.value = false;
    pageOpen.value = false;
    tab.value = id as SurfaceId;
  }
}

const session = ref<InstanceType<typeof AgentSession> & { openSurface: (id: string) => void }>();

const iconComponents = new Map<string, FunctionalComponent>();
function icon(name: string): FunctionalComponent {
  let component = iconComponents.get(name);
  if (!component) {
    component = (_props, { attrs }) => h(ConsoleIcon, { ...attrs, name });
    iconComponents.set(name, component);
  }
  return component;
}

const surfaces = computed<AgentSessionSurface[]>(() => {
  const invocation = props.invocation;
  const items: AgentSessionSurface[] = [];
  if (props.workspaceBase) items.push({ id: "workspace", label: "Workspace", icon: icon("i-lucide-folder-tree"), shortcut: "w" });
  if (invocation && invocationActivities(invocation).some(activity => activity.patches.length))
    items.push({ id: "diff", label: "Changes", icon: icon("i-lucide-git-compare-arrows"), shortcut: "c" });
  if (invocation?.observations.some(observation => observation.name === "agent.page.change"))
    items.push({ id: "page", label: "Page", icon: icon("i-lucide-mouse-pointer-click"), shortcut: "p" });
  items.push({ id: "trace", label: "Trace", icon: icon("i-lucide-list-tree"), shortcut: "t" });
  if (invocation?.configuration?.capabilities?.length)
    items.push({ id: "capabilities", label: "Capabilities", icon: icon("i-lucide-blocks"), shortcut: "a" });
  items.push({ id: "details", label: "Details", icon: icon("i-lucide-info"), shortcut: "d" });
  return items;
});

function openWorkspace(path?: string) {
  if (path) selectedPath.value = path;
  session.value?.openSurface("workspace");
}
defineExpose({ openWorkspace, openSurface: (id: SurfaceId) => session.value?.openSurface(id) });

function inspect(target: "agent" | "workspace", path?: string) {
  if (target === "workspace") openWorkspace(path);
  else session.value?.openSurface("details");
}

const workspaceModel = computed(() => ({
  selectedPath: selectedPath.value,
  "onUpdate:selectedPath": (path: string | undefined) => (selectedPath.value = path),
}));

const configuration = computed(() => props.invocation?.configuration);
const usage = computed(() => props.invocation?.usage);
const compact = new Intl.NumberFormat("en", { maximumFractionDigits: 1, notation: "compact" });
const tokens = (value: number | undefined) => value === undefined || value <= 0 ? undefined : compact.format(value);
const statusLabels: Record<AgentInvocationView["status"], string> = {
  cancelled: "Cancelled",
  completed: "Completed",
  failed: "Failed",
  pending: "Queued",
  running: "Working",
};
const statusIcons: Record<AgentInvocationView["status"], string> = {
  cancelled: "i-lucide-circle-slash",
  completed: "i-lucide-circle-check",
  failed: "i-lucide-circle-x",
  pending: "i-lucide-circle-dashed",
  running: "i-lucide-loader-circle",
};
const duration = computed(() => {
  const invocation = props.invocation;
  const end = invocation?.completedAt ?? invocation?.failedAt ?? invocation?.cancelledAt;
  if (!invocation?.startedAt || !end) return;
  const seconds = Math.round((Date.parse(end) - Date.parse(invocation.startedAt)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return;
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
});
const cost = computed(() => {
  const value = usage.value?.cost;
  if (!value) return;
  const usd = Number(value.usd);
  return value.usd && Number.isFinite(usd) ? `$${usd >= 0.01 ? usd.toFixed(2) : usd.toPrecision(2)}` : value.display;
});
const model = computed(() => configuration.value?.driver?.model?.id);
const harness = computed(() => invocationBrand(configuration.value?.driver?.kind ?? configuration.value?.driver?.provider));
const maker = computed(() => invocationModelMaker(model.value));
const harnessMark = () => invocationBrandMark(harness.value, "");
const makerMark = () => invocationBrandMark(maker.value, "");
const skills = computed(() => configuration.value?.skills ?? []);
const mcpServers = computed(() => configuration.value?.mcpServers ?? []);
const mcpIssues = computed(() => (configuration.value?.capabilities ?? []).flatMap((capability) => {
  const servers = capability.inspection?.state?.servers;
  if (!Array.isArray(servers)) return [];
  return servers.flatMap((server) => {
    if (!server || typeof server !== "object" || Array.isArray(server)) return [];
    const { connectionName, kind, name, status } = server;
    if (typeof name !== "string" || typeof status !== "string" || (kind !== "credential" && kind !== "permission" && kind !== "availability")) return [];
    return [{ name, status, reconnect: kind === "credential" && typeof connectionName === "string" ? consoleConnectionLocation(connectionName) : undefined }];
  });
}));
const replayLabels = new Map([
  ["agent.replay.resumed", "Resumed after interruption"],
  ["agent.replay.model", "Model replies reused"],
  ["agent.replay.repair", "Tool repairs reused"],
  ["agent.replay.tool", "Tool results reused"],
  ["agent.replay.blocked", "Unsafe retries blocked"],
  ["agent.replay.retried", "Safe tools retried"],
  ["agent.replay.oversized", "Steps over the size limit"],
  ["agent.replay.incomplete", "Incomplete step logs"],
  ["agent.replay.missing", "Missing or incompatible logs"],
  ["agent.replay.ended", "Model loops already finished"],
]);
const replay = computed(() => {
  const counts = new Map<string, number>();
  for (const { name } of props.invocation?.observations ?? []) {
    const label = replayLabels.get(name);
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts];
});
const pageChanges = computed(() => props.invocation?.observations.filter(observation => observation.name === "agent.page.change").length ?? 0);
const changedFiles = computed(() => {
  const invocation = props.invocation;
  if (!invocation) return 0;
  const files = new Set<string>();
  for (const activity of invocationActivities(invocation))
    for (const path of activity.paths) files.add(path);
  return files.size;
});
</script>

<template>
  <AgentSession
    ref="session"
    v-model:panel-open="panelOpen"
    v-model:maximized="maximized"
    class="console-agent-session"
    :title="title"
    :surfaces="surfaces"
    :surface="surface"
    storage-key="vitehub-console:session-layout"
    :default-panel-open="false"
    @update:surface="selectSurface"
  >
    <template #heading>
      <span v-if="project" class="hidden max-w-40 shrink-0 truncate text-sm text-muted sm:inline">{{ project }}</span>
      <span v-if="project" class="hidden text-sm text-dimmed sm:inline" aria-hidden="true">/</span>
      <AgentSessionTitle>{{ title }}</AgentSessionTitle>
    </template>

    <template #actions>
      <ConsoleSessionCopyLink />
      <slot name="actions" />
    </template>

    <template #body>
      <div class="console-agent-session__body">
        <div v-if="invocation && error" class="m-3 shrink-0">
          <ConsoleState compact :error="error" title="Could not refresh this session" :retry="() => emit('refresh')" />
        </div>
        <ConsoleAlert
          v-if="mcpIssues.length"
          class="m-3 w-auto shrink-0"
          color="warning"
          icon="i-lucide-plug-zap"
          :title="mcpIssues.length === 1 ? 'This session ran without the tools of 1 MCP server' : `This session ran without the tools of ${mcpIssues.length} MCP servers`"
        >
          <template #description>
            <ul class="grid gap-1">
              <li v-for="issue in mcpIssues" :key="issue.name" class="flex flex-wrap items-baseline gap-x-2">
                <span class="font-medium text-highlighted">{{ issue.name }}</span>
                <span>{{ issue.status }}</span>
                <RouterLink v-if="issue.reconnect" :to="issue.reconnect" class="underline underline-offset-2">Reconnect</RouterLink>
              </li>
            </ul>
          </template>
        </ConsoleAlert>
        <ConsoleSessionLoading v-if="loading && !invocation" class="min-h-0 flex-1" />
        <ConsoleState
          v-else-if="error && !invocation"
          :error="error"
          title="Could not load this session"
          :retry="() => emit('refresh')"
        />
        <AgentInvocation
          v-else-if="invocation"
          :header="false"
          :invocation="invocation"
          :selected-activity-id="selectedActivityId"
          :workspace-inspectable="true"
          class="min-h-0 flex-1"
          @inspect="inspect"
        />
      </div>
    </template>

    <template v-if="invocation" #details>
      <AgentSessionDetailsSection title="Session">
        <AgentSessionDetailsRow label="Status" :value="statusLabels[invocation.status]" :tone="invocation.status === 'failed' ? 'error' : 'neutral'">
          <template #icon><ConsoleIcon :name="statusIcons[invocation.status]" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow v-if="duration" label="Duration" :value="duration">
          <template #icon><ConsoleIcon name="i-lucide-timer" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow
          v-if="changedFiles"
          label="Changed files"
          :value="changedFiles"
          @click="session?.openSurface('diff')"
        >
          <template #icon><ConsoleIcon name="i-lucide-file-diff" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow
          v-if="pageChanges"
          label="Page changes"
          :value="pageChanges"
          @click="session?.openSurface('page')"
        >
          <template #icon><ConsoleIcon name="i-lucide-mouse-pointer-click" /></template>
        </AgentSessionDetailsRow>
      </AgentSessionDetailsSection>
      <AgentSessionDetailsSection v-if="replay.length" title="Replay">
        <AgentSessionDetailsRow v-for="[label, count] in replay" :key="label" :label :value="count" />
      </AgentSessionDetailsSection>
      <AgentSessionDetailsSection v-if="model || harness || skills.length || mcpServers.length" title="Agent">
        <AgentSessionDetailsRow v-if="model" :label="invocationModelName(model)" :title="model">
          <template #icon><component :is="makerMark" v-if="maker" /><ConsoleIcon v-else name="i-lucide-cpu" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow v-if="harness && harness.label !== maker?.label" :label="harness.label" value="Harness">
          <template #icon><ConsoleIcon v-if="harness.id === 'fallback'" name="i-lucide-bot" /><component :is="harnessMark" v-else /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow
          v-if="skills.length"
          label="Skills"
          :value="skills.length"
          :title="skills.map(skill => skill.name).join(', ')"
          @click="session?.openSurface('details')"
        >
          <template #icon><ConsoleIcon name="i-lucide-sparkles" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow
          v-if="mcpServers.length"
          label="MCP servers"
          :value="mcpServers.map(server => server.name).join(', ')"
        >
          <template #icon><ConsoleIcon name="i-lucide-plug" /></template>
        </AgentSessionDetailsRow>
      </AgentSessionDetailsSection>
      <AgentSessionDetailsSection v-if="usage" title="Usage">
        <AgentSessionDetailsRow
          v-if="cost"
          :label="usage.cost?.estimated ? 'Estimated cost' : 'Cost'"
          :value="cost"
          :title="usage.cost?.source ? `Prices from ${usage.cost.source}` : undefined"
        >
          <template #icon><ConsoleIcon name="i-lucide-coins" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow v-if="tokens(usage.inputTokens)" label="Input" :value="tokens(usage.inputTokens)">
          <template #icon><ConsoleIcon name="i-lucide-arrow-down-to-line" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow v-if="tokens(usage.cachedInputTokens)" label="Cached input" :value="tokens(usage.cachedInputTokens)">
          <template #icon><ConsoleIcon name="i-lucide-database" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow v-if="tokens(usage.outputTokens)" label="Output" :value="tokens(usage.outputTokens)">
          <template #icon><ConsoleIcon name="i-lucide-arrow-up-from-line" /></template>
        </AgentSessionDetailsRow>
        <AgentSessionDetailsRow v-if="tokens(usage.reasoningTokens)" label="Reasoning" :value="tokens(usage.reasoningTokens)">
          <template #icon><ConsoleIcon name="i-lucide-brain" /></template>
        </AgentSessionDetailsRow>
      </AgentSessionDetailsSection>
      <AgentSessionDetailsSection>
        <AgentSessionDetailsRow label="All details" @click="session?.openSurface('details')">
          <template #icon><ConsoleIcon name="i-lucide-sliders-horizontal" /></template>
        </AgentSessionDetailsRow>
      </AgentSessionDetailsSection>
    </template>

    <template #surface="{ surface }">
      <ConsolePageChanges
        v-if="invocation && surface.id === 'page'"
        :key="`${invocation.id}:page`"
        class="console-agent-session__surface"
        :invocation="invocation"
        @refresh="emit('refresh')"
      />
      <ConsoleSessionInspector
        v-else-if="invocation"
        :key="`${invocation.id}:${surface.id}`"
        v-bind="surface.id === 'workspace' ? workspaceModel : {}"
        class="console-agent-session__surface"
        :invocation="invocation"
        :view="surface.id as SurfaceId"
        :maximizable="false"
        :workspace-base="workspaceBase"
        @focus-activity="emit('focusActivity', $event)"
      />
    </template>
  </AgentSession>
</template>

<style>
.console-agent-session__body {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}

/* The timeline keeps clear of an inline details card, like AgentSession's own lane. */
.console-agent-session .vh-invocation-thread {
  padding-inline-end: var(--vh-agent-session-inset-end, 0);
}

.console-agent-session__surface {
  flex: 1 1 0;
  min-height: 0;
}

.console-agent-session__surface[data-single-view] {
  border-inline-start: 0;
}
</style>
