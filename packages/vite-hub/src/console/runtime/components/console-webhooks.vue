<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Status, StatusIndicator, StatusLabel } from "@vite-hub/ui";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { ConsoleContributedSection } from "../definitions";
import { consoleDateTime } from "../client/format";
import { isConsoleSectionReadOnly } from "../client/read-only";
import { queryChoice, querySelection, useConsoleQuery } from "../client/route-query";
import { useConsoleToast } from "../client/toast";
import {
  canRedeliverDelivery,
  changeWebhookDelivery,
  deliveryLastResult,
  deliveryMemberEndpoint,
  memberEndpointOwner,
  memberEndpointResult,
  memberWebhookPrefix,
  readMemberEndpoints,
  readPendingWebhookDeliveries,
  readWebhookDeliveries,
  readWebhookDelivery,
  readWebhooks,
  setMemberEndpointDisabled,
  testWebhook,
  webhookAttempts,
  webhookCountdown,
  webhookDebounceLabel,
  webhookEventCount,
  webhookLogFilters,
  webhookStateStatus,
  webhookTabs,
} from "../client/webhooks";
import type { ConsoleMemberEndpoint, ConsoleWebhook, ConsoleWebhookDelivery, ConsoleWebhookLogFilter } from "../client/webhooks";
import { consoleEmptyDocs, consoleEmptyPrompt } from "../client/prompts/empty";
import { invocationBrand, invocationBrandMark } from "./invocation/internal/invocation-brand";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleWebhookSubscriptions from "./console-webhook-subscriptions.vue";
import ConsoleConfirm from "./console-confirm.vue";
import Icon from "./console-icon.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleSection from "./console-section.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleState from "./console-state.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleTabs from "./console-tabs.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

const props = defineProps<{
  definitionsBase: string;
  details: ConsoleContributedSection;
  sectionsBase: string;
}>();

const apiBase = props.sectionsBase.replace(/\/sections$/, "");
const { delivery: openId, owner: ownerFilter, state: filter, tab, webhook: webhookFilter } = useConsoleQuery({
  delivery: querySelection(),
  owner: querySelection({ history: "replace" }),
  state: queryChoice(webhookLogFilters, "all", { history: "replace" }),
  tab: queryChoice(webhookTabs, "application", { history: "replace" }),
  webhook: querySelection({ history: "replace" }),
});

const toast = useConsoleToast();
const readOnly = ref(true);
const personalOnly = computed(() => props.details.view.kind === "webhooks" && props.details.view.personalOnly);
const personalReadOnly = computed(() => props.details.view.kind === "webhooks" ? props.details.view.personalReadOnly ?? readOnly.value : true);
const personal = computed(() => personalOnly.value || tab.value === "personal");

const webhooks = ref<ConsoleWebhook[]>([]);
const memberEndpoints = ref<ConsoleMemberEndpoint[]>();
const memberEndpointsError = ref<unknown>();
const pending = ref<ConsoleWebhookDelivery[]>([]);
const deliveries = ref<ConsoleWebhookDelivery[]>([]);
const loading = ref(true);
const error = ref<unknown>();
const pendingError = ref<unknown>();
const deliveriesError = ref<unknown>();
const deliveriesLoading = ref(true);
let request: AbortController | undefined;
let logRequest: AbortController | undefined;

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const [listed, waiting, members] = await Promise.allSettled([readWebhooks(controller.signal), readPendingWebhookDeliveries(controller.signal), readMemberEndpoints(controller.signal), loadLog()]);
  if (controller.signal.aborted) return;
  if (members.status === "fulfilled") {
    memberEndpoints.value = members.value;
    memberEndpointsError.value = undefined;
  } else memberEndpointsError.value = members.reason;
  if (listed.status === "fulfilled") {
    webhooks.value = listed.value;
    error.value = undefined;
  } else error.value = listed.reason;
  if (waiting.status === "fulfilled") {
    pending.value = waiting.value;
    pendingError.value = undefined;
  } else {
    pending.value = [];
    pendingError.value = waiting.reason;
  }
  loading.value = false;
}

async function loadLog(): Promise<void> {
  logRequest?.abort();
  const controller = new AbortController();
  logRequest = controller;
  deliveriesLoading.value = true;
  try {
    const next = await readWebhookDeliveries({ filter: filter.value, owner: ownerFilter.value, webhook: webhookFilter.value }, controller.signal);
    if (controller.signal.aborted) return;
    deliveries.value = next;
    deliveriesError.value = undefined;
  } catch (cause) {
    if (controller.signal.aborted) return;
    deliveries.value = [];
    deliveriesError.value = cause;
  } finally {
    if (logRequest === controller) deliveriesLoading.value = false;
  }
}

watch([filter, ownerFilter, webhookFilter], () => { if (!personal.value) void loadLog(); });

const now = ref(Date.now());
watch(() => !personal.value && pending.value.length > 0, (waiting, _previous, onCleanup) => {
  now.value = Date.now();
  if (!waiting) return;
  const clock = setInterval(() => (now.value = Date.now()), 1_000);
  onCleanup(() => clearInterval(clock));
}, { immediate: true });

const nextChange = computed(() => {
  const active = [...pending.value, ...deliveries.value].filter(entry => entry.state === "pending" || entry.state === "sending");
  return active.reduce<number | undefined>((soonest, entry) => {
    const at = entry.state === "sending" ? 0 : entry.dueAt;
    return soonest === undefined || at < soonest ? at : soonest;
  }, undefined);
});
watch([nextChange, loading, deliveriesLoading, personal], ([at, listsLoading, logLoading, showPersonal], _previous, onCleanup) => {
  if (at === undefined || listsLoading || logLoading || showPersonal) return;
  const dueReload = setTimeout(() => void load(), Math.min(Math.max(0, at - Date.now()) + 3_000, 2 ** 31 - 1));
  onCleanup(() => clearTimeout(dueReload));
});

const tabItems = [{ label: "Application", value: "application" }, { label: "Personal", value: "personal" }];
function chooseTab(value: string | number): void {
  const next = webhookTabs.find(entry => entry === value);
  if (next) tab.value = next;
}

const filterItems = webhookLogFilters.map(value => ({ label: value === "all" ? "All" : webhookStateStatus(value).label, value }));
const filterLabel = computed(() => filterItems.find(item => item.value === filter.value)?.label.toLowerCase() ?? "");

function chooseFilter(value: string | number): void {
  const next = webhookLogFilters.find(entry => entry === value);
  if (next) filter.value = next as ConsoleWebhookLogFilter;
}

const memberList = computed(() => memberEndpoints.value ?? []);
const memberRows = computed(() => memberList.value.map(endpoint => ({ endpoint, result: memberEndpointResult(endpoint) })));
const ownerItems = computed(() => [
  { label: "All owners", value: "all" },
  ...memberList.value.map(endpoint => ({ label: memberEndpointOwner(endpoint), value: endpoint.owner })),
]);
const endpointItems = computed(() => [
  { label: "All endpoints", value: "all" },
  ...webhooks.value.map(webhook => ({ label: webhook.name, value: webhook.name })),
  ...memberList.value.map(endpoint => ({ label: `${agentLabel(endpoint.agent)} · ${memberEndpointOwner(endpoint)}`, value: `${memberWebhookPrefix}${endpoint.id}` })),
]);
const chooseOwner = (value: unknown) => { ownerFilter.value = typeof value === "string" && value !== "all" ? value : undefined; };
const chooseEndpoint = (value: unknown) => { webhookFilter.value = typeof value === "string" && value !== "all" ? value : undefined; };
const logFiltered = computed(() => filter.value !== "all" || Boolean(ownerFilter.value || webhookFilter.value));

function agentLabel(agent: string | null): string {
  return agent === "subscription" ? "Subscription" : invocationBrand(agent ?? undefined)?.label ?? "Agent";
}
const agentMark = (agent: string | null) => () => invocationBrandMark(invocationBrand(agent ?? undefined), "size-3.5");

function deliveryTarget(entry: ConsoleWebhookDelivery): string {
  if (!entry.webhook.startsWith(memberWebhookPrefix)) return entry.webhook;
  const endpoint = deliveryMemberEndpoint(entry, memberList.value);
  return endpoint ? `${memberEndpointOwner(endpoint)} · ${agentLabel(endpoint.agent)}` : "A removed member endpoint";
}

const canSendNow = (entry: ConsoleWebhookDelivery) => !entry.webhook.startsWith(memberWebhookPrefix) || deliveryMemberEndpoint(entry, memberList.value)?.mine === true;
const canRedeliver = (entry: ConsoleWebhookDelivery) => canRedeliverDelivery(entry, memberList.value);

const signatureLabels: Record<ConsoleWebhook["signature"], string> = { github: "GitHub signature", stripe: "Stripe signature" };

function variables(webhook: ConsoleWebhook): Array<{ label: string, name: string, set: boolean }> {
  return [{ label: "URL", name: webhook.url, set: webhook.urlSet }, { label: "Secret", name: webhook.secret, set: webhook.secretSet }];
}

const envLink = (name: string) => ({ name: "vitehub-console-env", query: { q: name } });
const isoTime = (value: number) => new Date(value).toISOString();

const busy = ref(new Set<string>());
async function run(key: string, label: string, action: () => Promise<unknown>): Promise<void> {
  if (busy.value.has(key)) return;
  busy.value = new Set([...busy.value, key]);
  try {
    await action();
    await load();
  } catch (cause) {
    toast.error(cause instanceof Error && cause.message ? cause.message : `Couldn't ${label}. Try again.`);
  } finally {
    const next = new Set(busy.value);
    next.delete(key);
    busy.value = next;
  }
}

const sendTest = (webhook: ConsoleWebhook) => run(`test:${webhook.name}`, "send the test", () => testWebhook(webhook.name));
const sendNow = (entry: ConsoleWebhookDelivery) => run(entry.id, "send it now", () => changeWebhookDelivery("flush", entry.id));
const redeliver = (entry: ConsoleWebhookDelivery) => run(entry.id, "redeliver", () => changeWebhookDelivery("redeliver", entry.id));
const toggleEndpoint = (endpoint: ConsoleMemberEndpoint) => run(endpoint.id, endpoint.disabledAt === null ? "disable the endpoint" : "enable the endpoint", () => setMemberEndpointDisabled(endpoint.id, endpoint.disabledAt === null));

const cancelling = ref<ConsoleWebhookDelivery>();
const cancelOpen = computed({ get: () => Boolean(cancelling.value), set: (open) => { if (!open) cancelling.value = undefined; } });
function confirmCancel(): void {
  const entry = cancelling.value;
  cancelling.value = undefined;
  if (entry) void run(entry.id, "cancel", () => changeWebhookDelivery("cancel", entry.id));
}

const opened = ref<ConsoleWebhookDelivery>();
const openedError = ref<unknown>();
let openRequest: AbortController | undefined;
async function loadOpened(): Promise<void> {
  openRequest?.abort();
  const id = openId.value;
  opened.value = undefined;
  openedError.value = undefined;
  if (!id) return;
  const controller = new AbortController();
  openRequest = controller;
  try {
    const value = await readWebhookDelivery(id, controller.signal);
    if (!controller.signal.aborted) opened.value = value;
  } catch (cause) {
    if (!controller.signal.aborted) openedError.value = cause;
  }
}
watch([openId, personal], () => { if (!personal.value) void loadOpened(); }, { immediate: true });
const detailOpen = computed({ get: () => !personal.value && Boolean(openId.value), set: (open) => { if (!open) openId.value = undefined; } });
const openedBody = computed(() => opened.value === undefined ? "" : JSON.stringify(opened.value.body, null, 2));

watch(personal, (showPersonal) => {
  if (showPersonal) {
    request?.abort();
    logRequest?.abort();
    openRequest?.abort();
    loading.value = false;
  } else {
    loading.value = true;
    void load();
  }
}, { immediate: true });
onMounted(() => {
  void isConsoleSectionReadOnly(props.sectionsBase, props.details.id).then((value) => { readOnly.value = value; });
});
onBeforeUnmount(() => {
  request?.abort();
  logRequest?.abort();
  openRequest?.abort();
});
</script>

<template>
  <ConsoleSearch :agents-base="`${apiBase}/agents`" :definitions-base="definitionsBase" :kv-base="`${apiBase}/kv`" :search-base="`${apiBase}/search`" :sections-base="sectionsBase" />
  <ConsoleDashboardPanel :id="`console-${details.id}`">
    <template #header>
      <ConsolePageHeader :title="details.label" :toggle="false">
        <template v-if="!personalOnly" #tabs>
          <ConsoleTabs :model-value="tab" :items="tabItems" aria-label="Webhooks" class="w-max" @update:model-value="chooseTab" />
        </template>
        <template #right>
          <ConsoleTooltip v-if="!personal" text="Refresh">
            <Button aria-label="Refresh" data-variant="ghost" data-size="xs" data-square :disabled="loading" :aria-busy="loading || undefined" @click="load"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </template>
      </ConsolePageHeader>
    </template>
    <template #body>
      <div class="flex flex-1 flex-col">
        <div v-if="personal" class="vitehub-console-page grid gap-8">
          <ConsoleWebhookSubscriptions :read-only="personalReadOnly" />
        </div>
        <ConsoleState v-else-if="error" :error="error" title="Couldn't load the webhooks" :retry="load" />
        <div v-else-if="loading" class="vitehub-console-page grid gap-3" aria-busy="true">
          <div data-slot="skeleton" aria-hidden="true" class="h-5 w-40" />
          <div v-for="index in 3" :key="index" data-slot="skeleton" aria-hidden="true" class="h-14 w-full" />
        </div>
        <ConsoleState
          v-else-if="!webhooks.length && memberEndpoints === undefined && !memberEndpointsError"
          icon="i-vitehub-webhooks"
          title="No webhooks yet"
          description="A webhook sends signed events from the app to a URL."
          :prompt="consoleEmptyPrompt('webhooks')"
          fix="Add `server/webhooks/<name>.ts` that default-exports `defineWebhook({ url, secret })`."
          :docs="consoleEmptyDocs('webhooks')"
        />
        <div v-else class="vitehub-console-page grid gap-8">
          <ConsoleSection
            v-if="memberEndpoints !== undefined || memberEndpointsError"
            title="Member endpoints"
            :count="memberEndpointsError ? undefined : memberList.length"
            :description="readOnly ? 'Members connect their agents from Send.' : 'Members connect from Send. A disabled endpoint stays off until you enable it or the member reconnects.'"
          >
            <ConsoleState v-if="memberEndpointsError" compact :error="memberEndpointsError" title="Couldn't load the member endpoints" :retry="load" />
            <div v-else-if="memberList.length" class="overflow-x-auto rounded-lg border border-default">
              <table class="w-full text-left text-[13px]">
                <thead>
                  <tr class="border-b border-default">
                    <th v-for="heading in ['Owner', 'Agent', 'Host', 'Last result']" :key="heading" scope="col" class="h-9 whitespace-nowrap px-3 text-xs font-medium text-dimmed">{{ heading }}</th>
                    <th v-if="!readOnly" scope="col" class="h-9 whitespace-nowrap px-3 text-right text-xs font-medium text-dimmed">Action</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-default">
                  <tr v-for="{ endpoint, result } in memberRows" :key="endpoint.id" :class="endpoint.disabledAt === null ? '' : 'text-muted'">
                    <td class="h-11 whitespace-nowrap px-3 py-2 font-medium" :class="endpoint.disabledAt === null ? 'text-highlighted' : ''" :title="endpoint.owner">{{ memberEndpointOwner(endpoint) }}</td>
                    <td class="whitespace-nowrap px-3 py-2">
                      <span class="inline-flex items-center gap-1.5" :class="endpoint.disabledAt === null ? '' : 'opacity-60'"><component :is="agentMark(endpoint.agent)" />{{ agentLabel(endpoint.agent) }}</span>
                    </td>
                    <td class="whitespace-nowrap px-3 py-2 text-xs text-muted" :class="endpoint.kind === 'url' ? 'font-mono' : ''">{{ endpoint.kind === "inbox" ? "Inbox" : endpoint.host }}</td>
                    <td class="whitespace-nowrap px-3 py-2 text-xs">
                      <Status :tone="result.tone">
                        <StatusIndicator />
                        <StatusLabel>{{ result.label }}<template v-if="result.at !== undefined"> · <ConsoleRelativeTime :value="isoTime(result.at)" /></template></StatusLabel>
                      </Status>
                    </td>
                    <td v-if="!readOnly" class="whitespace-nowrap px-3 py-2 text-right">
                      <Button
                        :aria-label="`${endpoint.disabledAt === null ? 'Disable' : 'Enable'} the endpoint of ${memberEndpointOwner(endpoint)}`"
                        data-variant="outline"
                        data-size="xs"
                        :disabled="busy.has(endpoint.id)"
                        :aria-busy="(busy.has(endpoint.id)) || undefined"
                        @click="toggleEndpoint(endpoint)"
                      >
                        <Icon v-if="busy.has(endpoint.id)" name="i-lucide-loader-circle" data-slot="spinner" />
                        <span data-slot="label">{{ endpoint.disabledAt === null ? 'Disable' : 'Enable' }}</span>
                      </Button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="flex rounded-lg border border-default py-6">
              <ConsoleState icon="i-vitehub-webhooks" title="No member has connected an agent." />
            </div>
          </ConsoleSection>

          <ConsoleSection v-if="webhooks.length" title="Endpoints" :count="webhooks.length">
            <ul class="divide-y divide-default rounded-lg border border-default">
              <li v-for="webhook in webhooks" :key="webhook.name" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
                <span class="grid min-w-0 flex-1 basis-56 gap-0.5">
                  <span class="truncate text-[13px] font-medium text-highlighted">{{ webhook.name }}</span>
                  <span class="truncate text-xs text-dimmed">
                    <span :class="webhook.host ? 'font-mono text-muted' : 'text-warning'">{{ webhook.host ?? "No URL" }}</span>
                    · {{ signatureLabels[webhook.signature] }} · {{ webhookDebounceLabel(webhook.debounceMs) }}
                  </span>
                  <span v-if="webhook.events" class="truncate text-xs text-dimmed">Triggers: <span class="font-mono text-muted">{{ webhook.events.length ? webhook.events.join(", ") : "none" }}</span></span>
                  <span class="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-xs">
                    <span v-for="variable in variables(webhook)" :key="variable.label" class="inline-flex min-w-0 items-center gap-1.5">
                      <span class="text-dimmed">{{ variable.label }}</span>
                      <RouterLink
                        :to="envLink(variable.name)"
                        class="truncate rounded-sm font-mono text-muted underline-offset-2 hover:text-highlighted hover:underline"
                        :aria-label="`${variable.name}, ${variable.set ? 'set' : 'not set'}. Open in Env`"
                      >{{ variable.name }}</RouterLink>
                      <span v-if="!variable.set" class="shrink-0 text-warning">not set</span>
                    </span>
                  </span>
                </span>
                <ConsoleTooltip v-if="!readOnly" :text="webhook.urlSet && webhook.secretSet ? 'Send a test delivery now, without the debounce' : 'Set the URL and secret in Env first'">
                  <Button
                    :aria-label="`Send a test to ${webhook.name}`"
                    data-variant="outline"
                    data-size="xs"
                    :disabled="(!webhook.urlSet || !webhook.secretSet) || (busy.has(`test:${webhook.name}`))"
                    :aria-busy="(busy.has(`test:${webhook.name}`)) || undefined"
                    @click="sendTest(webhook)"
                  >
                    <Icon v-if="busy.has(`test:${webhook.name}`)" name="i-lucide-loader-circle" data-slot="spinner" />
                    <Icon v-else name="i-lucide-send" data-slot="leadingIcon" />
                    <span data-slot="label">Send test</span>
                  </Button>
                </ConsoleTooltip>
              </li>
            </ul>
          </ConsoleSection>

          <ConsoleSection title="Pending" :count="pendingError ? undefined : pending.length" description="Each send with the same key restarts the debounce timer.">
            <ConsoleState v-if="pendingError" compact :error="pendingError" title="Couldn't load the pending sends" :retry="load" />
            <ul v-else-if="pending.length" class="divide-y divide-default rounded-lg border border-default">
              <li v-for="entry in pending" :key="entry.id" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
                <span class="grid min-w-0 flex-1 basis-56 gap-0.5">
                  <span class="truncate text-[13px] font-medium text-highlighted">{{ entry.event }}</span>
                  <span class="truncate text-xs text-dimmed">{{ deliveryTarget(entry) }} · {{ webhookEventCount(entry.count) }}<template v-if="entry.key"> · <span class="font-mono">{{ entry.key }}</span></template></span>
                </span>
                <span class="ms-auto shrink-0 text-xs tabular-nums text-muted" :title="consoleDateTime(entry.dueAt)">{{ webhookCountdown(entry.dueAt, now) }}</span>
                <template v-if="!readOnly">
                  <Button v-if="canSendNow(entry)" :aria-label="`Send ${entry.event} to ${deliveryTarget(entry)} now`" data-variant="outline" data-size="xs" :disabled="busy.has(entry.id)" @click="sendNow(entry)"><span data-slot="label">Send now</span></Button>
                  <Button :aria-label="`Cancel ${entry.event} to ${deliveryTarget(entry)}`" data-variant="outline" data-size="xs" :disabled="busy.has(entry.id)" @click="cancelling = entry"><span data-slot="label">Cancel</span></Button>
                </template>
              </li>
            </ul>
            <p v-else class="rounded-lg border border-dashed border-default px-3 py-4 text-center text-xs text-dimmed">No pending sends.</p>
          </ConsoleSection>

          <ConsoleSection title="Deliveries" :count="deliveriesError ? undefined : deliveries.length" description="The newest 100.">
            <template #actions>
              <div class="flex flex-wrap items-center gap-2">
                <template v-if="memberList.length">
                  <ConsoleSelect :model-value="ownerFilter ?? 'all'" :items="ownerItems" aria-label="Owner" class="min-w-32" @update:model-value="chooseOwner" />
                  <ConsoleSelect :model-value="webhookFilter ?? 'all'" :items="endpointItems" aria-label="Endpoint" class="min-w-36" @update:model-value="chooseEndpoint" />
                </template>
                <ConsoleTabs :model-value="filter" :items="filterItems" size="xs" class="w-max" aria-label="Delivery state" @update:model-value="chooseFilter" />
              </div>
            </template>
            <ConsoleState v-if="deliveriesError" compact :error="deliveriesError" title="Couldn't load the deliveries" :retry="loadLog" />
            <div v-else-if="deliveriesLoading && !deliveries.length" aria-busy="true">
              <div v-for="index in 3" :key="index" data-slot="skeleton" aria-hidden="true" class="my-1 h-12 w-full" />
            </div>
            <ul v-else-if="deliveries.length" class="divide-y divide-default overflow-hidden rounded-lg border border-default">
              <li v-for="entry in deliveries" :key="entry.id" class="relative flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 hover:bg-elevated">
                <Status class="w-20 shrink-0" :tone="webhookStateStatus(entry.state).tone" :label="webhookStateStatus(entry.state).label" />
                <span class="grid min-w-0 flex-1 basis-56 gap-0.5">
                  <!-- The button overlay makes the whole row open the delivery. -->
                  <button type="button" class="truncate rounded-sm text-left text-[13px] font-medium text-highlighted after:absolute after:inset-0" @click="openId = entry.id">{{ entry.event }}</button>
                  <span class="truncate text-xs text-dimmed">{{ deliveryTarget(entry) }} · {{ entry.attempts ? `${webhookAttempts(entry.attempts)} · ${deliveryLastResult(entry, memberList)}` : deliveryLastResult(entry, memberList) }}</span>
                </span>
                <span class="relative shrink-0 text-xs text-muted tabular-nums max-sm:hidden"><ConsoleRelativeTime :value="isoTime(entry.createdAt)" /></span>
                <Button
                  v-if="!readOnly && canRedeliver(entry)"
                  class="relative ms-auto"
                  :aria-label="`Redeliver ${entry.event} to ${deliveryTarget(entry)}`"
                  data-variant="outline"
                  data-size="xs"
                  :disabled="busy.has(entry.id)"
                  @click="redeliver(entry)"
                >
                  <span data-slot="label">Redeliver</span>
                </Button>
              </li>
            </ul>
            <p v-else class="rounded-lg border border-dashed border-default px-3 py-4 text-center text-xs text-dimmed">
              {{ !logFiltered ? "No deliveries yet. Send a test to see one here." : filter === "all" ? "No deliveries match these filters." : `No ${filterLabel} deliveries.` }}
            </p>
          </ConsoleSection>

          <p class="text-xs text-muted"><ConsoleCodeText :text="details.view.notice" /></p>
        </div>
      </div>
    </template>
  </ConsoleDashboardPanel>

  <ConsoleConfirm
    v-model:open="cancelOpen"
    title="Cancel this delivery?"
    :description="cancelling ? `This stops sending the ${webhookEventCount(cancelling.count)} of ${cancelling.event} to ${deliveryTarget(cancelling)}. ${canSendNow(cancelling) ? 'You can redeliver them later.' : 'You cannot redeliver them.'}` : undefined"
    confirm-label="Cancel delivery"
    cancel-label="Keep"
    destructive
    @confirm="confirmCancel"
  />

  <ConsoleDialog v-model:open="detailOpen" sheet :title="opened?.event ?? 'Delivery'" :description="openId">
    <template #body>
      <ConsoleState v-if="openedError" compact :error="openedError" title="Couldn't load the delivery" :retry="loadOpened" />
      <div v-else-if="!opened" class="grid gap-2" aria-busy="true">
        <div v-for="index in 6" :key="index" data-slot="skeleton" aria-hidden="true" class="h-4" :class="index % 2 ? 'w-2/3' : 'w-1/2'" />
      </div>
      <div v-else class="grid gap-4">
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-xs">
          <dt class="text-muted">State</dt>
          <dd><Status :tone="webhookStateStatus(opened.state).tone" :label="webhookStateStatus(opened.state).label" /></dd>
          <dt class="text-muted">Webhook</dt>
          <dd class="text-highlighted">{{ deliveryTarget(opened) }}</dd>
          <template v-if="opened.key">
            <dt class="text-muted">Key</dt>
            <dd class="font-mono text-highlighted">{{ opened.key }}</dd>
          </template>
          <dt class="text-muted">Events</dt>
          <dd class="text-highlighted tabular-nums">{{ opened.count }}</dd>
          <dt class="text-muted">Attempts</dt>
          <dd class="text-highlighted tabular-nums">{{ opened.attempts }}</dd>
          <dt class="text-muted">Last result</dt>
          <dd class="break-words text-highlighted">{{ deliveryLastResult(opened, memberList) }}</dd>
          <dt class="text-muted">Created</dt>
          <dd class="text-highlighted tabular-nums">{{ consoleDateTime(opened.createdAt) }}</dd>
          <template v-if="opened.state === 'pending'">
            <dt class="text-muted">Due</dt>
            <dd class="text-highlighted tabular-nums">{{ consoleDateTime(opened.dueAt) }}</dd>
          </template>
          <template v-if="opened.sentAt">
            <dt class="text-muted">Sent</dt>
            <dd class="text-highlighted tabular-nums">{{ consoleDateTime(opened.sentAt) }}</dd>
          </template>
        </dl>
        <section class="grid gap-1.5" aria-labelledby="webhook-delivery-body">
          <h3 id="webhook-delivery-body" class="text-xs font-medium text-highlighted">Body</h3>
          <pre class="overflow-auto rounded-md bg-elevated p-3 font-mono text-xs leading-5 text-toned"><code>{{ openedBody }}</code></pre>
        </section>
      </div>
    </template>
  </ConsoleDialog>
</template>
