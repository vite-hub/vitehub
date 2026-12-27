<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import * as v from "valibot";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { CopyButton } from "@vite-hub/ui";
import { createReusableTemplate, useMediaQuery, useVirtualList } from "@vueuse/core";
import { logPageSchema, logSourceInfoSchema } from "../../../logs/source";
import type { LogEntry, LogSourceInfo } from "../../../logs/source";
import { requestConsole } from "../client/request";
import { queryChoice, querySelection, queryText, useConsoleQuery } from "../client/route-query";
import { consoleClockTime, exactTimestamps } from "../client/format";
import { consoleEmptyDocs, consoleEmptyPrompt } from "../client/prompts/empty";
import { consoleFixPrompt } from "../client/prompts/problem";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePageToolbar from "./console-page-toolbar.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import ConsolePropertyList from "./console-property-list.vue";
import ConsoleSection from "./console-section.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleTabs from "./console-tabs.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

const props = defineProps<{ logsBase: string; sectionsBase: string }>();
const apiBase = props.sectionsBase.replace(/\/sections$/, "");
const levelValues = ["all", "debug", "info", "warn", "error"] as const;
const { entry: selectedId, level, q: text, view: mode } = useConsoleQuery({
  entry: querySelection(),
  level: queryChoice(levelValues, "all"),
  q: queryText(),
  view: queryChoice(["explorer", "stream"], "explorer", { history: "push" }),
});
const selectedProperties = computed(() => (selected.value ? [
  { label: "Time", mono: true, value: selected.value.timestamp },
  { label: "Service", value: selected.value.service },
  { label: "Event ID", mono: true, value: selected.value.id },
] : []));
function clearFilters(): void {
  text.value = "";
  level.value = "all";
}
const logDateFormat = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });
function logDate(timestamp: string) {
  const time = Date.parse(timestamp);
  return Number.isFinite(time) ? logDateFormat.format(time) : "";
}
const entries = shallowRef<LogEntry[]>([]);
const phone = useMediaQuery("(max-width: 640px)");
const coarse = useMediaQuery("(pointer: coarse)");
const rowHeight = computed(() => (phone.value ? 52 : coarse.value ? 44 : 32));
const {
  list: visibleEntries,
  containerProps,
  wrapperProps,
  scrollTo,
} = useVirtualList(entries, { itemHeight: () => rowHeight.value, overscan: 8 });
const source = ref<LogSourceInfo>();
const opened = shallowRef<LogEntry>();
watch([entries, selectedId], () => {
  const entry = entries.value.find((item) => item.id === selectedId.value);
  if (entry || !selectedId.value) opened.value = entry;
});
const selected = computed(() =>
  entries.value.find((entry) => entry.id === selectedId.value)
  ?? (opened.value?.id === selectedId.value ? opened.value : undefined)
  ?? entries.value[0],
);
function marked(entry: LogEntry): boolean {
  return phone.value ? selectedId.value === entry.id : selected.value?.id === entry.id;
}
const [DefineDetails, Details] = createReusableTemplate<{ heading: boolean }>();
const [DefineViewTabs, ViewTabs] = createReusableTemplate();
const detailOpen = computed({
  get: () => phone.value && Boolean(selectedId.value) && selected.value?.id === selectedId.value,
  set: (open: boolean) => {
    if (!open) selectedId.value = undefined;
  },
});
const structuredData = computed(() => JSON.stringify(selected.value?.data, null, 2));
const cursor = ref<string>();
const loading = ref(true);
const error = ref<unknown>();
const following = ref(false);
const dropped = ref(0);
let request: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let debounce: ReturnType<typeof setTimeout> | undefined;
let disposed = false;
const responseSchema = v.union([
  v.object({ source: v.null() }),
  v.object({ source: logSourceInfoSchema, page: logPageSchema }),
]);
const retention = computed(() =>
  source.value?.retention.kind === "memory"
    ? `Temporary · up to ${source.value.retention.maxEntries} events per process`
    : source.value?.retention.description,
);
const levels = [
  { label: "All levels", value: "all" },
  { label: "Debug", value: "debug" },
  { label: "Info", value: "info" },
  { label: "Warn", value: "warn" },
  { label: "Error", value: "error" },
];
const modeItems = [
  { label: "Explorer", value: "explorer" },
  { label: "Stream", value: "stream" },
];
function levelClass(value: string): string {
  return value === "error" ? "text-error" : value === "warn" ? "text-warning" : "text-muted";
}
const diagnostic = computed(() => {
  const data = selected.value?.data;
  if (!data) return undefined;
  const nested = v.safeParse(v.record(v.string(), v.unknown()), data.error ?? data.diagnostic);
  return nested.success ? nested.output : data;
});
const docs = computed(() => {
  const parsed = v.safeParse(v.string(), diagnostic.value?.docs);
  if (!parsed.success) return undefined;
  try {
    const url = new URL(parsed.output);
    return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
});
const fixPrompt = computed(() => diagnostic.value ? consoleFixPrompt({ code: diagnostic.value.code, fix: diagnostic.value.fix, docs: docs.value }) : undefined);
function exactTitle(value: string): string | undefined {
  const exact = exactTimestamps(value);
  return exact && `${exact.local}\n${exact.utc}`;
}
function field(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function isPageVisible(): boolean {
  return typeof document === "undefined" || (!document.hidden && document.visibilityState !== "hidden");
}
function isExpiredCursorError(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  return Reflect.get(cause, "code") === "LOGS_CURSOR_EXPIRED" || Reflect.get(cause, "status") === 409;
}
async function load(
  olderOrOptions: boolean | { force?: boolean; incremental?: boolean; older?: boolean } = false,
): Promise<void> {
  const older = typeof olderOrOptions === "boolean" ? olderOrOptions : olderOrOptions.older === true;
  const incremental = typeof olderOrOptions === "object" && olderOrOptions.incremental === true && !older && source.value?.supportsAfter === true && entries.value.length > 0;
  const force = typeof olderOrOptions === "object" && olderOrOptions.force === true;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = undefined;
  const params = new URLSearchParams({ limit: "200" });
  if (text.value.trim()) params.set("text", text.value.trim());
  if (level.value !== "all") params.set("level", level.value);
  if (older && cursor.value) params.set("cursor", cursor.value);
  if (incremental && entries.value[0]) params.set("after", entries.value[0].id);
  try {
    const result = v.parse(
      responseSchema,
      await requestConsole(props.logsBase, {
        ...(force ? { force: true } : {}),
        signal: controller.signal,
        query: Object.fromEntries(params),
      }),
    );
    if (controller.signal.aborted || disposed) return;
    source.value = result.source ?? undefined;
    if (!("page" in result)) {
      entries.value = [];
      return;
    }
    const page = result.page;
    if (incremental && result.source.supportsAfter) {
      if (page.cursor) {
        await load({ force: true });
        return;
      }
      if (page.entries.length > 0) {
        entries.value = [
          ...new Map(
            [...page.entries, ...entries.value].map((entry) => [entry.id, entry]),
          ).values(),
        ].slice(0, 1000);
        if (entries.value.length >= 1000) cursor.value = undefined;
        scrollTo(0);
      }
      dropped.value = page.dropped ?? dropped.value;
    } else {
      entries.value = older
        ? [
            ...new Map(
              [...entries.value, ...page.entries].map((entry) => [entry.id, entry]),
            ).values(),
          ].slice(0, 1000)
        : page.entries;
      cursor.value = entries.value.length < 1000 ? page.cursor : undefined;
      if (!older) scrollTo(0);
      dropped.value = page.dropped ?? 0;
    }
  } catch (cause) {
    if (!controller.signal.aborted && !disposed) {
      if (incremental && isExpiredCursorError(cause)) {
        if (request === controller) loading.value = false;
        await load({ force: true });
        return;
      }
      error.value = cause;
    }
  } finally {
    if (request === controller) loading.value = false;
  }
}
function schedule() {
  clearTimeout(timer);
  if (following.value && !disposed && isPageVisible())
    timer = setTimeout(async () => {
      if (!following.value || disposed || !isPageVisible()) return;
      await load({ incremental: true });
      schedule();
    }, 2000);
}
function onVisibilityChange() {
  if (!following.value || disposed) return;
  if (!isPageVisible()) {
    clearTimeout(timer);
    return;
  }
  clearTimeout(timer);
  void load({ incremental: true }).then(() => schedule());
}
watch(following, (_value, _previous, onCleanup) => {
  onCleanup(() => clearTimeout(timer));
  schedule();
});
watch([text, level], (_value, _previous, onCleanup) => {
  opened.value = undefined;
  clearTimeout(debounce);
  request?.abort();
  debounce = setTimeout(() => load(), 250);
  onCleanup(() => clearTimeout(debounce));
});
onMounted(() => {
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibilityChange);
  void load();
});
onBeforeUnmount(() => {
  disposed = true;
  if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibilityChange);
  request?.abort();
  clearTimeout(timer);
  clearTimeout(debounce);
});
</script>

<template>
    <DefineViewTabs>
      <ConsoleTabs v-model="mode" :items="modeItems" aria-label="Log view" />
    </DefineViewTabs>
    <ConsoleSearch :agents-base="`${apiBase}/agents`" :definitions-base="`${apiBase}/definitions`" :kv-base="`${apiBase}/kv`" :search-base="`${apiBase}/search`" :sections-base="sectionsBase" />
    <ConsoleDashboardPanel id="logs">
      <ConsolePageHeader title="Logs" :toggle="false">
        <template v-if="!phone" #tabs>
          <ViewTabs />
        </template>
        <template #right>
          <ConsoleTooltip text="Refresh logs">
            <Button
              aria-label="Refresh logs"
              data-variant="ghost"
              data-size="sm"
              data-square
              :disabled="loading"
              :aria-busy="loading || undefined"
              @click="load({ force: true })"
            >
              <Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" />
              <Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" />
            </Button>
          </ConsoleTooltip>
          <Button
            data-variant="ghost"
            data-size="sm"
            data-compact
            @click="following = !following"
          >
            <Icon :name="following ? 'i-lucide-pause' : 'i-lucide-play'" data-slot="leadingIcon" />
            <span data-slot="label">{{ following ? "Pause" : "Follow" }}</span>
          </Button>
        </template>
      </ConsolePageHeader>
      <ConsolePageToolbar>
        <template v-if="phone" #tabs>
          <ViewTabs />
        </template>
        <ConsoleInput
          v-model="text"
          icon="i-lucide-search"
          class="min-w-24 flex-1 max-w-80"
          placeholder="Search logs"
          aria-label="Search logs"
          :disabled="!!source && !source.filters.includes('text')"
        />
        <ConsoleSelect
          v-model="level"
          :items="levels"
          aria-label="Log level"
          :disabled="!!source && !source.filters.includes('level')"
          class="w-32"
        />
      </ConsolePageToolbar>
      <!-- A failed refresh keeps the loaded events on screen; a failed first load replaces them. -->
      <div v-if="error && entries.length" class="shrink-0 px-4 pt-3">
        <ConsoleState compact :error="error" title="Could not refresh logs" :retry="() => load()" />
      </div>
      <ConsoleState v-if="error && !entries.length" :error="error" title="Could not load logs" :retry="() => load()" />
      <ConsoleState
        v-else-if="!source && !loading"
        icon="i-vitehub-logs"
        title="Connect a log source"
        description="Logs shows the events of the dev server, or of the log backend that the app uses."
        :prompt="consoleEmptyPrompt('logs')"
        fix="Set `logs: true` to capture events in development, or set `logs.source` to a server module that reads your log backend."
        :docs="consoleEmptyDocs('logs')"
      />
      <div v-else class="logs-workspace min-h-0 flex-1">
        <section aria-label="Log events" class="flex min-h-0 min-w-0 flex-col">
          <div
            class="sticky top-0 z-10 flex justify-between bg-default px-5 py-2 text-xs text-muted"
          >
            <span class="tabular-nums">{{ entries.length === 1 ? "1 event" : `${entries.length} events` }}{{ following ? " · polling every 2s" : "" }}</span>
          </div>
          <p v-if="loading && !entries.length" role="status" class="p-6 text-sm text-muted">
            Loading events…
          </p>
          <ConsoleEmpty
            v-else-if="!entries.length"
            role="status"
            variant="naked"
            size="sm"
            icon="i-lucide-search"
            :title="text || level !== 'all' ? 'No events match these filters' : 'No events yet'"
            :description="text || level !== 'all' ? undefined : 'Events show here when the application logs them.'"
            :actions="text || level !== 'all' ? [{ label: 'Clear filters', variant: 'ghost', onClick: clearFilters }] : undefined"
           />
          <div v-bind="containerProps" class="min-h-0 flex-1 overflow-auto">
            <!-- The inset keeps the hover fill off the edges; data-focus-inset keeps the focus ring inside the scroller. -->
            <div v-bind="wrapperProps" data-virtual-list class="px-1">
              <button
                v-for="{ data: entry } in visibleEntries"
                :key="entry.id"
                type="button"
                data-touch-exact
                class="log-row w-full rounded-md text-left hover:bg-elevated"
                :class="[{ 'bg-elevated': marked(entry) }, mode]"
                :style="{ height: `${rowHeight}px` }"
                data-focus-inset
                :aria-pressed="marked(entry)"
                @click="selectedId = entry.id"
              >
                <time
                  class="log-time whitespace-nowrap font-mono text-xs text-muted tabular-nums"
                  :datetime="entry.timestamp"
                  :title="exactTitle(entry.timestamp)"
                  ><span class="log-date me-[1ch] text-dimmed">{{ logDate(entry.timestamp) }}</span>{{ consoleClockTime(entry.timestamp) }}</time
                >
                <span class="log-level font-mono text-xs uppercase" :class="levelClass(entry.level)">{{
                  entry.level
                }}</span>
                <span v-if="mode === 'explorer'" class="log-service truncate text-xs text-muted">{{
                  entry.service
                }}</span>
                <span class="log-message truncate text-[13px]">{{ entry.message }}</span>
              </button>
            </div>
          </div>
          <div v-if="cursor && !following" class="p-3">
            <Button
              data-variant="ghost"
              data-size="sm"
              :disabled="loading"
              :aria-busy="loading || undefined"
              @click="load(true)"
            >
              <Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" />
              Load older events
            </Button>
          </div>
        </section>
        <DefineDetails v-slot="{ heading }">
          <div v-if="selected" class="grid gap-5">
            <div v-if="heading" class="flex items-start justify-between gap-3">
              <h2 class="min-w-0 break-words text-sm font-medium text-highlighted">{{ selected.message }}</h2>
              <span class="shrink-0 font-mono text-xs uppercase leading-5" :class="levelClass(selected.level)">{{ selected.level }}</span>
            </div>
            <ConsolePropertyList :items="selectedProperties">
              <template #value="{ item }">{{ item.value }}</template>
            </ConsolePropertyList>
            <div
              v-if="
                diagnostic &&
                (diagnostic.code || diagnostic.name || diagnostic.why || diagnostic.fix)
              "
              class="space-y-3 text-sm"
            >
              <p v-if="diagnostic.code || diagnostic.name" class="font-mono text-xs text-error">
                {{ field(diagnostic.code ?? diagnostic.name) }}
              </p>
              <p v-if="diagnostic.why">{{ field(diagnostic.why) }}</p>
              <ConsoleCopyPrompt v-if="fixPrompt" :prompt="fixPrompt">
                <p><span class="text-muted">Fix </span>{{ field(diagnostic.fix) }}</p>
                <a :href="docs" target="_blank" rel="noopener noreferrer" class="text-primary underline">Documentation</a>
              </ConsoleCopyPrompt>
              <template v-else>
                <p v-if="diagnostic.fix">
                  <span class="text-muted">Fix </span>{{ field(diagnostic.fix) }}
                </p>
                <a
                  v-if="docs"
                  :href="docs"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-primary underline"
                  >Documentation</a
                >
              </template>
            </div>
            <ConsoleSection :level="3" title="Structured data">
              <template #actions>
                <CopyButton :key="selected.id" :value="structuredData" size="xs" color="neutral" aria-label="Copy structured data" />
              </template>
              <pre class="whitespace-pre-wrap break-all font-mono text-xs leading-4.5">{{ structuredData }}</pre>
            </ConsoleSection>
          </div>
          <ConsoleEmpty v-else-if="entries.length" variant="naked" size="sm" icon="i-lucide-mouse-pointer-click" title="No event selected" description="Select an event to inspect its data." />
        </DefineDetails>
        <aside
          aria-label="Event details"
          class="logs-details min-h-0 min-w-0 overflow-auto border-l border-default p-5"
        >
          <Details :heading="true" />
        </aside>
      </div>
      <footer
        v-if="source"
        class="flex flex-wrap justify-between gap-2 border-t border-default px-4 py-2 text-xs text-muted"
      >
        <span>{{ retention }}</span
        ><span v-if="dropped">{{ dropped }} dropped or evicted</span>
      </footer>
    </ConsoleDashboardPanel>
    <Dialog v-model:open="detailOpen">
      <DialogBackdrop class="fixed inset-0 bg-black/40 dark:bg-black/60" />
      <DialogContent class="fixed inset-y-0 end-0 start-auto m-0 flex h-dvh max-h-none w-[min(100vw-2rem,28rem)] max-w-none flex-col overflow-hidden border-0 border-s border-default bg-default p-0 text-sm text-default shadow-(--vh-shadow-dialog)">
        <div class="flex shrink-0 justify-end border-b border-default px-2 py-2">
          <DialogClose aria-label="Close" class="inline-flex shrink-0 items-center rounded-md border-0 bg-transparent p-1.5 text-muted hover:bg-elevated hover:text-default">
            <Icon name="i-lucide-x" class="size-4" />
          </DialogClose>
        </div>
        <DialogDescription class="sr-only">Event details</DialogDescription>
        <div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <div class="flex items-start gap-3">
            <DialogTitle class="m-0 min-w-0 flex-1 text-sm font-semibold wrap-anywhere text-highlighted">{{ selected?.message ?? "Event" }}</DialogTitle>
            <span v-if="selected" class="shrink-0 pt-0.5 font-mono text-xs uppercase" :class="levelClass(selected.level)">{{ selected.level }}</span>
          </div>
          <Details :heading="false" />
        </div>
      </DialogContent>
    </Dialog>
</template>

<style scoped>
.logs-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 38%);
}
.log-row {
  display: grid;
  gap: 12px;
  align-items: center;
  padding: 0 16px;
}
.log-row.explorer {
  grid-template-columns: 140px 40px 90px minmax(0, 1fr);
}
.log-row.stream {
  grid-template-columns: 140px 40px minmax(0, 1fr);
}
@media (max-width: 900px) {
  .log-row.explorer {
    grid-template-columns: 140px 40px minmax(0, 1fr);
  }
  .log-row.explorer > :nth-child(3) {
    display: none;
  }
}
@media (max-width: 640px) {
  .logs-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .logs-details,
  .log-date {
    display: none;
  }
  .log-row.explorer,
  .log-row.stream {
    align-content: center;
    gap: 2px 8px;
    grid-template-areas: "message message message" "level time service";
    grid-template-columns: auto auto minmax(0, 1fr);
  }
  .log-row.explorer > .log-service {
    display: block;
  }
  .log-message {
    grid-area: message;
  }
  .log-level {
    grid-area: level;
  }
  .log-time {
    grid-area: time;
  }
  .log-service {
    grid-area: service;
  }
}
</style>
