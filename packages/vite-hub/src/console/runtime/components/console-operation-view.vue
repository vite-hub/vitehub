<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { ConsoleContributedSection, ConsoleOperationAction, ConsoleOperationView } from "../definitions";
import { Status } from "@vite-hub/ui";

import { loadOperationItems, operationActionCall, operationActionQuestion, operationActions, operationActionUrl, operationCell, operationLink, operationStatus, operationSwitchCall, operationTime, operationValue } from "../client/operation-view";
import { isConsoleSectionReadOnly } from "../client/read-only";
import { requestConsoleOperation } from "../client/request";
import { useConsoleToast } from "../client/toast";
import { querySelection, queryText, useConsoleQuery } from "../client/route-query";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleConfirm from "./console-confirm.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePageToolbar from "./console-page-toolbar.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import ConsoleSwitch from "./console-switch.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleTabs from "./console-tabs.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

// The thread panel brings the comment parts of `@vite-hub/ui`, so it loads when a section asks for it.
const ConsoleCommentThread = defineAsyncComponent(() => import("./console-comment-thread.vue"));
const ConsoleCommentOnSite = defineAsyncComponent(() => import("./console-comment-on-site.vue"));

/**
 * A section that lists the result of an operation. The call runs over the Console RPC as the signed-in Console user, so
 * the operation checks access for each item and the list holds only what that user may read.
 */
const props = defineProps<{
  definitionsBase: string;
  details: ConsoleContributedSection;
  sectionsBase: string;
}>();

// The rail's Search button and Cmd+K open the search of the page. Its API routes sit next to the sections route.
const apiBase = props.sectionsBase.replace(/\/sections$/, "");
const view = computed(() => props.details.view as ConsoleOperationView);
// The filter and the search live in the URL, so a reload or a shared link opens the same list. The first filter is the
// default.
// `thread` is the item open in the side panel, so Back closes it and a link opens it.
const { filter: filterId, q: search, thread: selectedId } = useConsoleQuery({ filter: querySelection({ history: "replace" }), q: queryText(), thread: querySelection() });
const items = ref<Array<Record<string, unknown>>>([]);
const loading = ref(true);
const error = ref<unknown>();
let controller: AbortController | undefined;

const filters = computed(() => view.value.filters ?? []);
const filterItems = computed(() => filters.value.map((filter) => ({ label: filter.label, value: filter.id })));
const activeFilter = computed(() => filters.value.find((filter) => filter.id === filterId.value) ?? filters.value[0]);
/** Match full column values and their displayed text, such as the page, the author, or the comment. */
const visibleItems = computed(() => {
  const query = search.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter(item => view.value.columns.some(column => {
    const value = String(operationValue(item, column.key) ?? "").toLowerCase();
    return value.includes(query)
      || value.replaceAll(/\s+/g, " ").includes(query)
      || operationCell(item, column).toLowerCase().includes(query);
  }));
});

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  try {
    const result = await loadOperationItems(view.value, { ...activeFilter.value?.input }, current.signal);
    if (controller !== current) return;
    items.value = result;
    error.value = undefined;
  } catch (cause) {
    if (current.signal.aborted) return;
    items.value = [];
    error.value = cause;
  } finally {
    if (controller === current) loading.value = false;
  }
}

// A `switch` column flips a value with its operation. The row stays disabled until the list loads again.
const toast = useConsoleToast();
const readOnly = ref(false);
const switching = ref(new Set<string>());
async function flip(item: Record<string, unknown>, column: ConsoleOperationView["columns"][number], checked: boolean): Promise<void> {
  const call = operationSwitchCall(item, column, checked);
  const id = itemId(item);
  if (!call || switching.value.has(id)) return;
  switching.value = new Set([...switching.value, id]);
  try {
    await requestConsoleOperation(call.operation, call.input);
    await load();
  } catch {
    toast.error(`Couldn't change ${column.label.toLowerCase()}. Try again.`);
  } finally {
    const next = new Set(switching.value);
    next.delete(id);
    switching.value = next;
  }
}

// A row action calls its operation, then loads the list again. The row stays disabled until then.
const acting = ref(new Set<string>());
const asking = ref<{ action: ConsoleOperationAction, item: Record<string, unknown> }>();
const askOpen = computed({ get: () => Boolean(asking.value), set: (open) => { if (!open) asking.value = undefined; } });
const hasActions = computed(() => Boolean(view.value.actions?.length));

function ask(item: Record<string, unknown>, action: ConsoleOperationAction): void {
  if (action.confirm) asking.value = { action, item };
  else void act(item, action);
}

async function act(item: Record<string, unknown>, action: ConsoleOperationAction): Promise<void> {
  asking.value = undefined;
  const call = operationActionCall(item, action);
  const id = itemId(item);
  if (!call || acting.value.has(id)) return;
  // The tab opens during the click, so the browser does not block it while the operation runs.
  const tab = action.tab ? window.open("about:blank", "_blank") : undefined;
  if (tab) tab.opener = null;
  if (action.tab && !tab) {
    toast.error(`The browser blocked the new tab. Allow pop-ups for this site to ${action.label.toLowerCase()}.`);
    return;
  }
  acting.value = new Set([...acting.value, id]);
  try {
    const result = await requestConsoleOperation(call.operation, call.input);
    const url = tab ? operationActionUrl(result) : undefined;
    if (tab && url) {
      tab.location.href = url;
      // The person finishes in the other tab. The list loads again when they come back.
      window.addEventListener("focus", () => void load(), { once: true });
    }
    else tab?.close();
    await load();
  } catch (cause) {
    tab?.close();
    toast.error(cause instanceof Error && cause.message ? cause.message : `Couldn't ${action.label.toLowerCase()}. Try again.`);
  } finally {
    const next = new Set(acting.value);
    next.delete(id);
    acting.value = next;
  }
}

const detail = computed(() => view.value.detail);
// The row button holds the text of the item, such as the comment, so a screen reader names what it opens.
const openColumn = computed(() => view.value.columns.find(column => column.format === "excerpt") ?? view.value.columns[0]);
const itemId = (item: Record<string, unknown>) => String(operationValue(item, "id"));
const threadPanel = ref<{ canClose: () => boolean } | null>(null);
const selectedItem = computed(() => items.value.find(item => itemId(item) === selectedId.value));

// Query refs update before router guards run, so check drafts before changing the panel's id.
function selectThread(id: string): void {
  if (id === selectedId.value || threadPanel.value?.canClose() === false) return;
  selectedId.value = id;
}

const threadPages = computed(() => detail.value?.kind === "comment-thread"
  ? items.value.flatMap(item => operationValue(item, "subject.kind") === "page" ? [String(operationValue(item, "subject.id"))] : [])
  : []);

/** Reload through the operation so its filters, ordering, and pagination still apply after a mutation. */
function refreshItems(): void {
  void load();
}

function choose(id: string): void {
  filterId.value = id === filters.value[0]?.id ? undefined : id;
}

onMounted(() => {
  void load();
  if (hasActions.value || view.value.columns.some(column => column.format === "switch")) void isConsoleSectionReadOnly(props.sectionsBase, props.details.id).then((value) => { readOnly.value = value; });
});
watch(() => activeFilter.value?.id, () => void load());
onBeforeUnmount(() => controller?.abort());
</script>

<template>
    <ConsoleSearch :agents-base="`${apiBase}/agents`" :definitions-base="definitionsBase" :kv-base="`${apiBase}/kv`" :search-base="`${apiBase}/search`" :sections-base="sectionsBase" />
    <ConsoleDashboardPanel :id="`console-${details.id}`">
      <template #header>
        <ConsolePageHeader :title="details.label" :toggle="false">
          <template #right>
            <ConsoleTooltip text="Refresh">
              <Button aria-label="Refresh" data-variant="ghost" data-size="xs" data-square :disabled="loading" :aria-busy="loading || undefined" @click="load"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleCommentOnSite v-if="detail?.kind === 'comment-thread'" :pages="threadPages" size="xs" />
          </template>
        </ConsolePageHeader>
        <ConsolePageToolbar>
          <template v-if="filters.length" #tabs>
            <ConsoleTabs
              :model-value="activeFilter?.id"
              :items="filterItems"
              class="w-max"
              aria-label="Filter"
              @update:model-value="choose(String($event))"
            />
          </template>
          <ConsoleInput
            v-model="search"
            class="w-full sm:w-56"
            icon="i-lucide-search"
            :placeholder="`Filter ${details.label.toLowerCase()}…`"
            :aria-label="`Filter ${details.label}`"
          />
        </ConsolePageToolbar>
      </template>
      <template #body>
        <div class="flex flex-1 flex-col p-4">
          <ConsoleState v-if="error" :error="error" title="Couldn't load the list" :retry="load" />
          <div v-else-if="loading && !items.length">
            <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="my-1 h-9 rounded-md" />
          </div>
          <ConsoleState v-else-if="!items.length" :section="details.id" title="Nothing here yet" description="No item matches this filter." />
          <ConsoleEmpty
            v-else-if="!visibleItems.length"
            variant="naked"
            class="flex-1 py-12"
            icon="i-lucide-search"
            title="No matching items"
            :description="`Nothing matches “${search.trim()}”.`"
            :actions="[{ label: 'Clear search', color: 'neutral', variant: 'outline', onClick: () => { search = '' } }]"
           />
          <!-- A phone scrolls the table sideways instead of wrapping every cell to one word per line. -->
          <div v-else class="-mx-4 overflow-x-auto px-4">
            <table class="w-full min-w-xl text-left text-sm">
              <thead class="text-xs text-muted">
                <tr>
                  <th v-for="column in view.columns" :key="column.key" class="px-2 py-1.5 font-medium">{{ column.label }}</th>
                  <th v-if="hasActions && !readOnly" class="px-2 py-1.5"><span class="sr-only">Actions</span></th>
                  <th v-if="view.link" class="w-10 px-2 py-1.5"><span class="sr-only">{{ view.link.label ?? "Open" }}</span></th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="item in visibleItems"
                  :key="itemId(item)"
                  class="border-t border-default"
                  :class="detail ? 'relative hover:bg-elevated' : undefined"
                >
                  <td
                    v-for="column in view.columns"
                    :key="column.key"
                    class="px-2 py-2 align-top"
                    :class="{ 'whitespace-nowrap text-muted tabular-nums': column.format === 'datetime', 'whitespace-nowrap': column.format === 'status' }"
                  >
                    <!-- The button overlay makes the whole row open the item. The theme rings the button itself. -->
                    <button
                      v-if="detail && column === openColumn"
                      type="button"
                      class="rounded-md text-left after:absolute after:inset-0"
                      @click="selectThread(itemId(item))"
                    >{{ operationCell(item, column) }}</button>
                    <!-- Above the row button, so a flip does not open the item. The first column names the row. -->
                    <ConsoleSwitch
                      v-else-if="column.format === 'switch'"
                      class="relative"
                      size="sm"
                      :model-value="operationValue(item, column.key) === true"
                      :disabled="readOnly || switching.has(itemId(item))"
                      :aria-label="`${column.label}: ${operationCell(item, view.columns[0] ?? column)}`"
                      @update:model-value="flip(item, column, $event === true)"
                    />
                    <template v-else-if="column.format === 'status' && operationStatus(item, column)">
                      <Status :tone="operationStatus(item, column)!.tone" :label="operationStatus(item, column)!.label" />
                    </template>
                    <!-- Above the row button, so the tooltip with the exact time opens on hover. -->
                    <span v-else-if="column.format === 'datetime' && operationTime(item, column)" class="relative"><ConsoleRelativeTime :value="operationTime(item, column)!" /></span>
                    <template v-else>{{ operationCell(item, column) }}</template>
                  </td>
                  <td v-if="hasActions && !readOnly" class="px-2 py-1 text-right align-top whitespace-nowrap">
                    <!-- Above the row button, so an action does not open the item. -->
                    <Button
                      v-for="action in operationActions(item, view)"
                      :key="action.label"
                      class="relative"
                      :aria-label="`${action.label} ${operationCell(item, view.columns[0]!)}`"
                      data-variant="ghost"
                      data-size="xs"
                      :disabled="acting.has(itemId(item))"
                      @click="ask(item, action)"
                    >
                      <span data-slot="label">{{ action.label }}</span>
                    </Button>
                  </td>
                  <td v-if="view.link" class="px-2 py-1 text-right align-top">
                    <!-- Above the row button, so the link still opens the page. One icon keeps the row on one line. -->
                    <ConsoleTooltip v-if="operationLink(item, view)" :text="view.link.label ?? 'Open'">
                      <a
                        data-slot="button"
                        class="relative"
                        :aria-label="view.link.label ?? 'Open'"
                        data-variant="ghost"
                        data-size="sm"
                        data-square
                        :href="operationLink(item, view)"
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Icon name="i-lucide-external-link" data-slot="leadingIcon" />
                      </a>
                    </ConsoleTooltip>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <!-- The notice sits at the bottom of the pane while the list loads and when it is short, so it does not move. -->
          <p class="mt-auto pt-4 text-xs text-muted"><ConsoleCodeText :text="view.notice" /></p>
        </div>
      </template>
    </ConsoleDashboardPanel>
    <ConsoleConfirm
      v-model:open="askOpen"
      :title="asking ? `${asking.action.label}?` : ''"
      :description="asking ? operationActionQuestion(asking.item, asking.action) : undefined"
      :confirm-label="asking?.action.label ?? ''"
      destructive
      @confirm="asking && act(asking.item, asking.action)"
    />
    <ConsoleCommentThread
      ref="threadPanel"
      v-if="detail?.kind === 'comment-thread'"
      :id="selectedId"
      :initial="selectedItem"
      :view="view"
      @changed="refreshItems"
      @close="selectedId = undefined"
      @removed="refreshItems"
    />
</template>
