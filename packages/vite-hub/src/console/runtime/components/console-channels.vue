<script setup lang="ts">
import { consoleDateTime } from "../client/format";
import { Button } from "@ui-sdk/vue/button";
import { inlineChannelArchiveMedia } from "@vite-hub/internal/channel-archive";
import { ChatMessage, Status } from "@vite-hub/ui";
import type { UIMessage } from "ai";
import type { LocationQueryValue } from "vue-router";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { requestConsole } from "../client/request";
import { queryText, useConsoleQuery } from "../client/route-query";
import { consoleMountBase, consoleMountPath, encodeAgentRouteParam } from "../console-route";
import { consoleEmptyDocs, consoleEmptyPrompt } from "../client/prompts/empty";
import { rememberConsoleSection } from "../sections";
import ConsoleEmpty from "./console-empty.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import { isSafeExternalUrl } from "./invocation/internal/url";
import ConsoleBadge from "./console-badge.vue";
import ConsoleAlert from "./console-alert.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

interface Retention {
  durable: boolean;
  maxMessages: number;
  mode: "durable-transcripts" | "provider-window";
  warning?: string;
}

interface ChannelRow {
  deliveries: boolean;
  agent: string;
  channel: string;
  conversations: boolean;
  provider: string;
  retention?: Retention;
  simulated: boolean;
  simulator?: string;
}

interface ThreadRow {
  invocationCount: number;
  lastMessageAt?: string;
  participants: string[];
  thread: string;
  title?: string;
}

interface AttachmentRow {
  mimeType?: string;
  name?: string;
  type?: string;
  url?: string;
}

interface DeliveryRow {
  error?: string;
  id: string;
  invocationId?: string;
  reason?: string;
  receivedAt: string;
  sourceId: string;
  status: string;
}

interface MessageRow {
  attachments: AttachmentRow[];
  at?: string;
  author: { isBot?: boolean; name?: string };
  id: string;
  invocationId?: string;
  role: "assistant" | "system" | "user";
  source: "invocation" | "provider" | "transcript";
  text: string;
}

const props = defineProps<{
  agentsBase: string;
  channelsBase: string;
  definitionsBase: string;
  kvBase: string;
  searchBase: string;
  sectionsBase: string;
}>();

const route = useRoute();
const router = useRouter();
const channels = ref<ChannelRow[]>([]);
const threads = ref<ThreadRow[]>([]);
const threadsCursor = ref<string>();
const messages = ref<MessageRow[]>([]);
const messagesCursor = ref<string>();
const deliveries = ref<DeliveryRow[]>([]);
const deliveriesLoading = ref(false);
const retention = ref<Retention>();
const channelsLoading = ref(true);
const threadsLoading = ref(false);
const messagesLoading = ref(false);
const downloading = ref<"json" | "markdown">();
const error = ref<unknown>();
const simulatorFrame = ref<HTMLIFrameElement>();
let channelsRequest: AbortController | undefined;
let threadsRequest: AbortController | undefined;
let messagesRequest: AbortController | undefined;
let deliveriesRequest: AbortController | undefined;
let deliveriesSelection: Pick<ChannelRow, "agent" | "channel"> | undefined;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value instanceof Object && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function localPath(value: unknown): string | undefined {
  const path = text(value);
  return path?.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\") ? path : undefined;
}

function queryString(value: LocationQueryValue | LocationQueryValue[]): string | undefined {
  return value === null || Array.isArray(value) ? undefined : value;
}

function parseRetention(value: unknown): Retention {
  const source = record(value);
  return {
    durable: source.durable === true,
    maxMessages: typeof source.maxMessages === "number" ? source.maxMessages : 100,
    mode: source.mode === "durable-transcripts" ? "durable-transcripts" : "provider-window",
    ...(text(source.warning) ? { warning: text(source.warning)! } : {}),
  };
}

const selectedAgent = computed(() => queryString(route.query.agent) ?? "");
const selectedChannel = computed(() => queryString(route.query.channel));
const selectedThread = computed(() => queryString(route.query.thread));
const selected = computed(() => channels.value.find(entry => entry.agent === selectedAgent.value && entry.channel === selectedChannel.value));
const sendOnly = computed(() => selected.value && !selected.value.deliveries && !selected.value.conversations);
const { q: threadSearch } = useConsoleQuery({ q: queryText() });
function clearThreadSearch(): void {
  threadSearch.value = "";
}
const visibleThreads = computed(() => {
  const query = threadSearch.value.trim().toLowerCase();
  if (!query) return threads.value;
  return threads.value.filter(thread => [thread.title ?? "", ...thread.participants, thread.thread].join(" ").toLowerCase().includes(query));
});

function isAbort(failure: unknown): boolean {
  return failure instanceof Object && "name" in failure && failure.name === "AbortError";
}

async function loadChannels(): Promise<void> {
  channelsRequest?.abort();
  const controller = new AbortController();
  channelsRequest = controller;
  channelsLoading.value = true;
  try {
    const value = record(await requestConsole(props.channelsBase, { signal: controller.signal }));
    channels.value = list(value.channels).map(entry => {
      const path = entry.simulated === true ? localPath(entry.simulator) : undefined;
      const simulator = path ? consoleMountPath(consoleMountBase(window.location.pathname), path) : undefined;
      return {
        agent: text(entry.agent) ?? "",
        channel: text(entry.channel) ?? "",
        conversations: entry.conversations === true,
        deliveries: entry.deliveries !== false,
        provider: text(entry.provider) ?? "",
        ...(entry.retention === undefined ? {} : { retention: parseRetention(entry.retention) }),
        simulated: entry.simulated === true,
        ...(simulator ? { simulator } : {}),
      };
    });
    error.value = undefined;
  } catch (failure) {
    if (!isAbort(failure)) error.value = failure;
  } finally {
    if (channelsRequest === controller) channelsLoading.value = false;
  }
}

async function loadThreads(mode: "append" | "refresh" | "replace" = "replace"): Promise<void> {
  threadsRequest?.abort();
  const append = mode === "append";
  const entry = selected.value;
  if (!entry?.conversations) {
    threads.value = [];
    threadsCursor.value = undefined;
    return;
  }
  const controller = new AbortController();
  threadsRequest = controller;
  threadsLoading.value = true;
  if (mode === "replace") threads.value = [];
  try {
    const value = record(await requestConsole(`${props.channelsBase}/threads`, {
      query: { ...address(entry), cursor: append ? threadsCursor.value : undefined },
      signal: controller.signal,
    }));
    const page = list(value.threads).map((thread): ThreadRow => ({
      invocationCount: Number(thread.invocationCount) || 0,
      ...(text(thread.lastMessageAt) ? { lastMessageAt: text(thread.lastMessageAt)! } : {}),
      participants: Array.isArray(thread.participants) ? thread.participants.filter((name): name is string => !!text(name)) : [],
      thread: text(thread.thread) ?? "",
      ...(text(thread.title) ? { title: text(thread.title)! } : {}),
    }));
    threads.value = append ? [...threads.value, ...page] : page;
    threadsCursor.value = text(value.nextCursor);
    error.value = undefined;
  } catch (failure) {
    if (!isAbort(failure)) error.value = failure;
  } finally {
    if (threadsRequest === controller) threadsLoading.value = false;
  }
}

async function loadMessages(append = false): Promise<void> {
  messagesRequest?.abort();
  const entry = selected.value;
  const thread = selectedThread.value;
  if (!entry || !thread) {
    messages.value = [];
    messagesCursor.value = undefined;
    return;
  }
  const controller = new AbortController();
  messagesRequest = controller;
  messagesLoading.value = true;
  if (!append) messages.value = [];
  try {
    const value = record(await requestConsole(`${props.channelsBase}/conversation`, {
      query: { ...address(entry), cursor: append ? messagesCursor.value : undefined, thread },
      signal: controller.signal,
    }));
    const page = list(value.messages).map((message): MessageRow => ({
      attachments: list(message.attachments).map(attachment => ({
        ...(text(attachment.mimeType) ? { mimeType: text(attachment.mimeType)! } : {}),
        ...(text(attachment.name) ? { name: text(attachment.name)! } : {}),
        ...(text(attachment.type) ? { type: text(attachment.type)! } : {}),
        ...(text(attachment.url) ? { url: text(attachment.url)! } : {}),
      })),
      ...(text(message.at) ? { at: text(message.at)! } : {}),
      author: { ...(record(message.author).isBot === true ? { isBot: true } : {}), ...(text(record(message.author).name) ? { name: text(record(message.author).name)! } : {}) },
      id: text(message.id) ?? "",
      ...(text(message.invocationId) ? { invocationId: text(message.invocationId)! } : {}),
      role: message.role === "assistant" || message.role === "system" ? message.role : "user",
      source: message.source === "invocation" || message.source === "transcript" ? message.source : "provider",
      text: text(message.text) ?? "",
    }));
    messages.value = append ? [...messages.value, ...page] : page;
    messagesCursor.value = text(value.nextCursor);
    retention.value = parseRetention(value.retention);
    error.value = undefined;
  } catch (failure) {
    if (!isAbort(failure)) error.value = failure;
  } finally {
    if (messagesRequest === controller) messagesLoading.value = false;
  }
}

async function loadDeliveries(): Promise<void> {
  deliveriesRequest?.abort();
  const entry = selected.value;
  if (!entry?.deliveries || selectedThread.value || entry.simulator) {
    deliveriesRequest = undefined;
    deliveriesSelection = undefined;
    deliveries.value = [];
    deliveriesLoading.value = false;
    return;
  }
  if (deliveriesSelection?.agent !== entry.agent || deliveriesSelection?.channel !== entry.channel) deliveries.value = [];
  deliveriesSelection = entry;
  const controller = new AbortController();
  deliveriesRequest = controller;
  deliveriesLoading.value = true;
  try {
    const value = record(await requestConsole(`${props.channelsBase}/deliveries`, {
      query: address(entry),
      signal: controller.signal,
    }));
    if (controller.signal.aborted) return;
    deliveries.value = list(value.deliveries).map((delivery): DeliveryRow => ({
      ...(text(delivery.error) ? { error: text(delivery.error)! } : {}),
      id: text(delivery.id) ?? "",
      ...(text(delivery.invocationId) ? { invocationId: text(delivery.invocationId)! } : {}),
      ...(text(delivery.reason) ? { reason: text(delivery.reason)! } : {}),
      receivedAt: text(delivery.receivedAt) ?? "",
      sourceId: text(delivery.sourceId) ?? "",
      status: text(delivery.status) ?? "received",
    }));
    error.value = undefined;
  } catch (failure) {
    if (!controller.signal.aborted && !isAbort(failure)) error.value = failure;
  } finally {
    if (deliveriesRequest === controller) deliveriesLoading.value = false;
  }
}

const deliveryTones: Record<string, "error" | "neutral" | "success" | "warning"> = {
  completed: "success",
  failed: "error",
  rejected: "neutral",
  running: "success",
};

function deliveryOutcome(delivery: DeliveryRow): string {
  const detail = delivery.reason ?? delivery.error;
  return detail ? `${delivery.status}: ${detail}` : delivery.status;
}

function deliveryRoute(delivery: DeliveryRow): string | undefined {
  const agent = selectedAgent.value;
  return agent && delivery.invocationId
    ? router.resolve({ name: "vitehub-console-invocation", params: { agent: encodeAgentRouteParam(agent), invocation: delivery.invocationId } }).href
    : undefined;
}

function address(entry: Pick<ChannelRow, "agent" | "channel">): { agent?: string; channel: string } {
  return entry.agent ? { agent: entry.agent, channel: entry.channel } : { channel: entry.channel };
}

function channelLabel(entry: Pick<ChannelRow, "agent" | "channel">): string {
  return entry.agent ? `${entry.agent} · ${entry.channel}` : entry.channel;
}

function select(query: { agent?: string; channel?: string; thread?: string }): void {
  const search = query.thread && (query.agent ?? "") === selectedAgent.value && query.channel === selectedChannel.value ? threadSearch.value.trim() : "";
  void router.push({ query: { ...query, ...(search ? { q: search } : {}) } });
}

function when(value: string | undefined): string {
  return value && Number.isFinite(Date.parse(value)) ? consoleDateTime(value) : "";
}

function view(message: MessageRow): UIMessage {
  return { id: message.id, parts: [{ text: message.text || " ", type: "text" }], role: message.role };
}

function invocationRoute(message: MessageRow): string | undefined {
  const agent = selectedAgent.value;
  return agent && message.invocationId && !message.invocationId.startsWith("invocation:")
    ? router.resolve({ name: "vitehub-console-invocation", params: { agent, invocation: message.invocationId } }).href
    : undefined;
}

function save(name: string, type: string, parts: BlobPart[]): void {
  const url = URL.createObjectURL(new Blob(parts, { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function download(format: "json" | "markdown"): Promise<void> {
  const entry = selected.value;
  const thread = selectedThread.value;
  if (!entry || !thread) return;
  downloading.value = format;
  try {
    const value = record(await requestConsole(`${props.channelsBase}/export`, {
      query: { ...address(entry), format, media: format === "json" ? "true" : "false", thread },
    }));
    const name = text(value.filename) ?? (format === "json" ? "history.json" : "conversation.md");
    if (format === "json") {
      const archive = inlineChannelArchiveMedia(record(JSON.parse(text(value.text) ?? "{}")) as { messages: Record<string, unknown>[] }, list(value.media).map(file => ({ base64: text(file.base64) ?? "", path: text(file.path) ?? "" })));
      save(name, "application/json", [`${JSON.stringify(archive, null, 2)}\n`]);
    } else save(name, "text/markdown", [text(value.text) ?? ""]);
  } catch (failure) {
    error.value = failure;
  } finally {
    downloading.value = undefined;
  }
}

function onSimulatorMessage(event: MessageEvent): void {
  const frame = simulatorFrame.value?.contentWindow;
  if (!frame || event.source !== frame || event.origin !== location.origin) return;
  if (record(event.data).type === "vitehub:channel-reply") void loadThreads("refresh");
}

watch(() => [selectedAgent.value, selectedChannel.value], () => void loadThreads());
watch(() => [selectedAgent.value, selectedChannel.value, selectedThread.value], () => {
  void loadMessages();
  void loadDeliveries();
});
watch(channels, () => {
  void loadThreads();
  void loadMessages();
  void loadDeliveries();
});

onMounted(() => {
  rememberConsoleSection("channels");
  window.addEventListener("message", onSimulatorMessage);
  void loadChannels();
});

onBeforeUnmount(() => {
  window.removeEventListener("message", onSimulatorMessage);
  channelsRequest?.abort();
  threadsRequest?.abort();
  messagesRequest?.abort();
  deliveriesRequest?.abort();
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

    <ConsoleDashboardPanel id="channels-conversation">
      <ConsolePageHeader title="Channels" :description="selectedThread ?? selected?.channel" :toggle="false">
        <template #right>
          <a v-if="selected?.simulator" data-slot="button" data-variant="outline" data-size="sm" data-compact :href="selected.simulator" target="_blank" rel="noopener"><Icon name="i-lucide-external-link" data-slot="leadingIcon" /><span data-slot="label">Open chat</span></a>
          <template v-if="selectedThread">
            <Button data-variant="outline" data-size="sm" :disabled="(Boolean(downloading)) || (downloading === 'markdown')" :aria-busy="(downloading === 'markdown') || undefined" @click="download('markdown')"><Icon v-if="downloading === 'markdown'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-download" data-slot="leadingIcon" /><span data-slot="label">Markdown</span></Button>
            <Button data-variant="outline" data-size="sm" :disabled="(Boolean(downloading)) || (downloading === 'json')" :aria-busy="(downloading === 'json') || undefined" @click="download('json')"><Icon v-if="downloading === 'json'" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-download" data-slot="leadingIcon" /><span data-slot="label">JSON</span></Button>
          </template>
          <ConsoleTooltip text="Refresh">
            <Button aria-label="Refresh" data-variant="ghost" data-size="sm" data-square :disabled="channelsLoading || threadsLoading || messagesLoading || deliveriesLoading" :aria-busy="(channelsLoading || threadsLoading || messagesLoading || deliveriesLoading) || undefined" @click="loadChannels"><Icon v-if="channelsLoading || threadsLoading || messagesLoading || deliveriesLoading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
          </ConsoleTooltip>
        </template>
      </ConsolePageHeader>

      <ConsoleState v-if="error" :error="error" title="Could not load Channels" :retry="loadChannels" />
      <div v-else class="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav class="flex max-h-[40vh] min-h-0 shrink-0 flex-col gap-1 overflow-y-auto border-b border-default p-2 md:max-h-none md:w-80 md:border-r md:border-b-0" aria-label="Channels and threads">
          <template v-if="channelsLoading && !channels.length">
            <div v-for="index in 4" :key="index" data-slot="skeleton" aria-hidden="true" class="my-0.5 h-10 rounded-md" />
          </template>
          <ConsoleEmpty v-else-if="!channels.length" variant="naked" size="xs" icon="i-lucide-message-square" title="No Channels yet" />
          <template v-else>
            <div
              v-for="entry in channels"
              :key="`${entry.agent}/${entry.channel}`"
              class="flex shrink-0 items-center"
            >
              <button
                type="button"
                class="vitehub-console__section-link min-w-0 flex-1 text-start"
                :aria-current="entry === selected && !selectedThread ? 'true' : undefined"
                @click="select(address(entry))"
              >
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm">{{ channelLabel(entry) }}</span>
                  <span class="block truncate text-xs text-muted">{{ entry.provider }}{{ entry.simulated ? " · simulated" : !entry.retention ? "" : entry.retention.durable ? " · durable" : " · provider window" }}</span>
                </span>
                <ConsoleBadge v-if="entry.simulated" class="shrink-0" color="neutral" variant="subtle" size="sm" label="Simulated" />
              </button>
              <a v-if="entry.simulator" :href="entry.simulator" :aria-label="`Open ${channelLabel(entry)} chat page`" class="shrink-0 px-2 text-xs text-muted hover:text-default">Chat page</a>
            </div>
          </template>

          <template v-if="selected">
            <p class="mt-3 px-2 text-xs font-medium text-muted">Threads</p>
            <ConsoleInput
              v-if="selected.conversations && threads.length"
              v-model="threadSearch"
              class="mt-1 w-full shrink-0"
              icon="i-lucide-search"
              placeholder="Filter threads…"
              aria-label="Filter threads"
            />
            <ConsoleEmpty v-if="!selected.conversations" variant="naked" size="xs" icon="i-lucide-messages-square" title="No threads to show" description="This Channel keeps its own history and has no conversation per thread." />
            <template v-else-if="threadsLoading && !threads.length">
              <div v-for="index in 4" :key="index" data-slot="skeleton" aria-hidden="true" class="my-0.5 h-10 rounded-md" />
            </template>
            <template v-else-if="threads.length">
              <ConsoleEmpty
                v-if="!visibleThreads.length"
                variant="naked"
                size="xs"
                icon="i-lucide-search"
                :title="`No loaded thread matches “${threadSearch.trim()}”`"
                description="The search checks only the threads that loaded."
                :actions="[{ label: 'Clear search', variant: 'ghost', onClick: clearThreadSearch }]"
               />
              <button
                v-for="thread in visibleThreads"
                :key="thread.thread"
                type="button"
                class="vitehub-console__section-link shrink-0 text-start"
                :aria-current="thread.thread === selectedThread ? 'true' : undefined"
                :title="thread.thread"
                @click="select({ ...address(selected), thread: thread.thread })"
              >
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm">{{ thread.title || thread.participants.join(", ") || thread.thread }}</span>
                  <span class="block truncate text-xs text-muted">
                    {{ thread.invocationCount }} {{ thread.invocationCount === 1 ? "run" : "runs" }}<template v-if="thread.lastMessageAt"> · {{ when(thread.lastMessageAt) }}</template>
                  </span>
                </span>
              </button>
              <Button v-if="threadsCursor" class="mt-1 self-start" data-variant="ghost" data-size="sm" :disabled="threadsLoading" :aria-busy="threadsLoading || undefined" @click="loadThreads('append')"><Icon v-if="threadsLoading" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Load more</span></Button>
            </template>
            <ConsoleEmpty v-else variant="naked" size="xs" icon="i-lucide-messages-square" title="No conversations yet" description="A thread shows here after an Agent answers in it." />
          </template>
        </nav>

        <section class="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Conversation">
          <!-- The warning is about a transcript, so it shows only when a thread is open. -->
          <ConsoleAlert
            v-if="selectedThread && (retention ?? selected?.retention)?.warning"
            class="m-3"
            color="warning"
            icon="i-lucide-triangle-alert"
            title="Older messages may be missing"
            :description="(retention ?? selected?.retention)?.warning"
          />
          <!-- The chat page belongs to the Agent. The Console only shows it, and keeps it while a thread is open, so
               the chat is still there after the thread closes. -->
          <iframe
            v-if="selected?.simulator"
            v-show="!selectedThread"
            ref="simulatorFrame"
            :key="selected.simulator"
            class="min-h-0 w-full flex-1 border-0"
            :src="selected.simulator"
            :title="`Chat with ${channelLabel(selected)}`"
          />
          <div v-if="messagesLoading && !messages.length" class="grid gap-3 p-4" aria-busy="true">
            <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="h-12" :class="index % 2 ? 'w-2/3' : 'ms-auto w-1/2'" />
          </div>
          <div v-else-if="selected && !selectedThread && !selected.simulator && deliveriesLoading && !deliveries.length" class="grid gap-2 p-4" aria-busy="true">
            <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="h-10" />
          </div>
          <section v-else-if="selected && !selectedThread && !selected.simulator && deliveries.length" class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4" aria-label="Received messages">
            <h2 class="mb-2 text-sm font-medium">Received messages</h2>
            <p class="mb-3 text-xs text-muted">What happened to each message the Channel received, newest first. Choose a thread to read a conversation.</p>
            <ol class="flex flex-col divide-y divide-default text-sm">
              <li v-for="delivery in deliveries" :key="delivery.id" class="vitehub-console__delivery flex flex-wrap items-center gap-x-3 gap-y-1 py-2" :data-status="delivery.status">
                <Status :tone="deliveryTones[delivery.status] ?? 'warning'" :label="deliveryOutcome(delivery)" />
                <span class="text-xs text-muted">{{ when(delivery.receivedAt) }} · {{ delivery.sourceId }}</span>
                <a v-if="deliveryRoute(delivery)" :href="deliveryRoute(delivery)" class="ms-auto text-xs text-muted underline">Open run</a>
              </li>
            </ol>
          </section>
          <ConsoleState
            v-else-if="!channelsLoading && !channels.length"
            icon="i-vitehub-channels"
            title="No Channels yet"
            description="An Agent with a Channel, such as Slack or Teams, shows its threads here."
            :prompt="consoleEmptyPrompt('channels')"
            fix="Define a Channel in `server/channels` with an adapter from `vite-hub/channels/adapters`, and list its name in the Agent."
            :docs="consoleEmptyDocs('channels')"
          />
          <ConsoleEmpty
            v-else-if="sendOnly || (!selectedThread && !selected?.simulator)"
            variant="naked"
            class="flex-1 py-16"
            icon="i-vitehub-channels"
            :title="sendOnly ? 'Send-only Channel' : selected ? 'Choose a thread' : 'Choose a Channel'"
            :description="sendOnly ? 'This Channel does not receive messages.' : `Read a whole conversation from the provider history, the transcripts, and the Agent's runs, then download it.`"
           />
          <ConsoleEmpty v-else-if="selectedThread && !messages.length" variant="naked" class="flex-1 py-16" icon="i-lucide-message-square-off" title="No messages found" description="The provider and the transcripts have nothing for this thread." />
          <ol v-else-if="selectedThread" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <li v-for="message in messages" :key="message.id">
              <ChatMessage :message="view(message)">
                <template #header>
                  <span class="text-xs text-muted">{{ message.author.name || (message.role === "assistant" ? "Agent" : "Unknown") }} · {{ when(message.at) }}</span>
                  <Status v-if="message.source !== 'provider'" tone="neutral" :label="message.source === 'transcript' ? 'transcript' : 'from the run'" />
                </template>
                <template #actions>
                  <ul v-if="message.attachments.length" class="flex flex-wrap gap-2 text-xs">
                    <li v-for="(attachment, index) in message.attachments" :key="index" class="flex items-center gap-1 text-muted">
                      <Icon name="i-lucide-paperclip" class="size-3" />
                      <a v-if="attachment.url && isSafeExternalUrl(attachment.url)" :href="attachment.url" target="_blank" rel="noreferrer noopener" class="underline">{{ attachment.name || attachment.type || "attachment" }}</a>
                      <span v-else>{{ attachment.name || attachment.type || "attachment" }}</span>
                    </li>
                  </ul>
                  <a v-if="invocationRoute(message)" :href="invocationRoute(message)" class="text-xs text-muted underline">Open run</a>
                </template>
              </ChatMessage>
            </li>
            <li v-if="messagesCursor" class="self-center">
              <Button data-variant="ghost" data-size="sm" :disabled="messagesLoading" :aria-busy="messagesLoading || undefined" @click="loadMessages(true)"><Icon v-if="messagesLoading" name="i-lucide-loader-circle" data-slot="spinner" /><span data-slot="label">Load more</span></Button>
            </li>
          </ol>
        </section>
      </div>
    </ConsoleDashboardPanel>
</template>
