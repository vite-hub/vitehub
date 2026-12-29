<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { ConsoleContributedSection, ConsoleOperationAction, ConsoleOperationView } from "../definitions";
import { CopyButton, Status } from "@vite-hub/ui";

import { useViewerTrust } from "../client/plugin-view";
import { loadOperationItems, operationActionCall, operationActionQuestion, operationActions, operationActionUrl, operationCell, operationCellTitle, operationLink, operationSecondary, operationStatus, operationSwitchCall, operationTime, operationValue, runOperationAction } from "../client/operation-view";
import { commentsPageVisitUrl } from "../client/comment-on-site";
import { consoleSiteAccessProject } from "../client/site-access";
import { isConsoleSectionReadOnly } from "../client/read-only";
import { requestConsoleOperation } from "../client/request";
import { useConsoleToast } from "../client/toast";
import { querySelection, queryText, useConsoleQuery } from "../client/route-query";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleConfirm from "./console-confirm.vue";
import ConsoleViewerTrust from "./console-viewer-trust.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePageToolbar from "./console-page-toolbar.vue";
import ConsolePopover from "./console-popover.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import ConsoleSwitch from "./console-switch.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleTabs from "./console-tabs.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";

const ConsolePluginComponent = defineAsyncComponent(() => import("./console-plugin-component.vue"));
const ConsoleOperationDetail = defineAsyncComponent(() => import("./console-operation-detail.vue"));
const ConsoleCommentThread = defineAsyncComponent(() => import("./console-comment-thread.vue"));
const ConsoleCommentOnSite = defineAsyncComponent(() => import("./console-comment-on-site.vue"));

const props = defineProps<{
  definitionsBase: string;
  details: ConsoleContributedSection;
  sectionsBase: string;
}>();

const apiBase = props.sectionsBase.replace(/\/sections$/, "");
const view = computed(() => props.details.view as ConsoleOperationView);
const { filter: filterId, item: selectedItemId, q: search, thread: selectedId } = useConsoleQuery({ filter: querySelection({ history: "replace" }), item: querySelection(), q: queryText(), thread: querySelection() });
const { access, enabled, remember } = useViewerTrust();
const items = ref<Array<Record<string, unknown>>>([]);
const loading = ref(true);
const error = ref<unknown>();
let controller: AbortController | undefined;

const filters = computed(() => view.value.filters ?? []);
const filterItems = computed(() => filters.value.map((filter) => ({ label: filter.label, value: filter.id })));
const activeFilter = computed(() => filters.value.find((filter) => filter.id === filterId.value) ?? filters.value[0]);
const visibleItems = computed(() => {
  const query = search.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter(item => view.value.columns.some(column => {
    const value = String(operationValue(item, column.key) ?? "").toLowerCase();
    return value.includes(query)
      || value.replaceAll(/\s+/g, " ").includes(query)
      || operationCell(item, column).toLowerCase().includes(query)
      || operationSecondary(item, column).toLowerCase().includes(query);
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

const acting = ref(new Set<string>());
const asking = ref<{ action: ConsoleOperationAction, item: Record<string, unknown> }>();
const askOpen = computed({ get: () => Boolean(asking.value), set: (open) => { if (!open) asking.value = undefined; } });
const hasActions = computed(() => Boolean(view.value.actions?.length || view.value.actionCommand));
const inlineFilter = computed(() => hasActions.value && !filters.value.length);

function ask(item: Record<string, unknown>, action: ConsoleOperationAction): void {
  if (action.confirm) asking.value = { action, item };
  else void act(item, action);
}

async function act(item: Record<string, unknown>, action: ConsoleOperationAction): Promise<void> {
  asking.value = undefined;
  const call = operationActionCall(item, action);
  const id = itemId(item);
  if (!call || acting.value.has(id)) return;
  const tab = action.tab ? window.open("about:blank", "_blank") : undefined;
  if (tab) tab.opener = null;
  if (action.tab && !tab) {
    toast.error(`The browser blocked the new tab. Allow pop-ups for this site to ${action.label.toLowerCase()}.`);
    return;
  }
  acting.value = new Set([...acting.value, id]);
  try {
    const result = await runOperationAction(call, action);
    const url = tab ? operationActionUrl(result) : undefined;
    if (tab && url) {
      tab.location.href = url;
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
const openColumn = computed(() => view.value.columns.find(column => column.format === "excerpt") ?? view.value.columns[0]);
const itemId = (item: Record<string, unknown>) => String(operationValue(item, "id"));
const detailPanel = ref<{ refresh: () => void } | null>(null);
const threadPanel = ref<{ canClose: () => boolean } | null>(null);
const selectedItem = computed(() => items.value.find(item => itemId(item) === (detail.value?.kind === "spec" ? selectedItemId.value : selectedId.value)));

function selectRow(id: string): void {
  if (detail.value?.kind === "spec") {
    selectedItemId.value = id;
    return;
  }
  if (id === selectedId.value || threadPanel.value?.canClose() === false) return;
  selectedId.value = id;
}

const threadPages = computed(() => detail.value?.kind === "comment-thread"
  ? items.value.flatMap(item => operationValue(item, "subject.kind") === "page" ? [String(operationValue(item, "subject.id"))] : [])
  : []);

function actionCommand(item: unknown): string {
  const path = view.value.actionCommand;
  return path ? String(operationValue(item, path) ?? "") : "";
}

function itemLink(item: unknown): string | undefined {
  const href = operationLink(item, view.value);
  return href && detail.value?.kind === "comment-thread" ? commentsPageVisitUrl(href, consoleSiteAccessProject()) : href;
}

function refreshItems(): void {
  detailPanel.value?.refresh();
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
            <ConsoleInput
              v-if="inlineFilter"
              v-model="search"
              type="search"
              class="sm:w-48 [&_[data-console=input-leading]]:pointer-events-none"
              variant="ghost"
              :class="search ? 'w-32' : 'w-11 max-sm:focus-within:w-32'"
              icon="i-lucide-search"
              placeholder="Filter…"
              :aria-label="`Filter ${details.label}`"
            />
            <ConsoleTooltip text="Refresh">
              <Button aria-label="Refresh" data-variant="ghost" data-size="xs" data-square :disabled="loading" :aria-busy="loading || undefined" @click="refreshItems"><Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleCommentOnSite v-if="detail?.kind === 'comment-thread'" :pages="threadPages" size="xs" />
          </template>
        </ConsolePageHeader>
        <ConsolePageToolbar v-if="!inlineFilter">
          <template v-if="filters.length" #tabs>
            <ConsoleTabs
              :model-value="activeFilter?.id"
              :items="filterItems"
              class="w-max"
              aria-label="Filter"
              @update:model-value="choose(String($event))"
            />
          </template>
          <ConsoleViewerTrust v-if="view.component && access?.key" :key="access.key" :url="access.url" :enabled="enabled" @change="remember" />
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
        <div class="vitehub-console-page flex flex-1 flex-col">
          <ConsoleState v-if="error" :error="error" title="Couldn't load the list" :retry="load" />
          <div v-else-if="loading && !items.length">
            <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="my-1 h-9 rounded-md" />
          </div>
          <ConsoleState v-else-if="!items.length" :section="details.id" :title="filterId ? `No ${details.label.toLowerCase()} match this filter` : 'Nothing here yet'" />
          <ConsolePluginComponent v-else-if="view.component && enabled" :key="JSON.stringify([access?.key, details.id, view.component])" :entry="view.component" :section="details.id" :items="items" :query="search" />
          <ConsoleEmpty
            v-else-if="!visibleItems.length"
            variant="naked"
            class="flex-1 py-12"
            icon="i-lucide-search"
            data-export-omit
            :title="`No items match “${search.trim()}”`"
            :actions="[{ label: 'Clear search', color: 'neutral', variant: 'outline', onClick: () => { search = '' } }]"
           />
          <div v-else-if="view.layout === 'entries'" class="@container">
            <ol class="mx-auto max-w-3xl @5xl:max-w-7xl @5xl:columns-2 @5xl:gap-16">
              <li v-for="item in visibleItems" :key="itemId(item)" class="break-inside-avoid pb-8 wrap-anywhere">
                <h2 class="text-lg font-semibold text-highlighted @xl:pl-[calc(5rem+0.75rem)]">{{ operationCell(item, view.columns[0]!) }}</h2>
                <dl class="grid grid-cols-1 items-baseline gap-x-3 @xl:grid-cols-[5rem_minmax(0,1fr)]">
                  <template v-for="column in view.columns.slice(1)" :key="column.key">
                    <template v-if="operationCell(item, column)">
                      <dt class="mt-2 text-xs text-muted @xl:mt-1.5 @xl:text-right @xl:text-sm">{{ column.label }}</dt>
                      <dd class="min-w-0 whitespace-pre-line @xl:mt-1.5">{{ operationValue(item, column.key) }}</dd>
                    </template>
                  </template>
                </dl>
              </li>
            </ol>
          </div>
          <div v-else class="@container -mx-4 overflow-x-auto px-4">
            <table class="w-full text-left text-sm" :class="hasActions ? '@max-2xl:block' : 'min-w-xl'">
              <thead class="text-xs text-muted" :class="{ '@max-2xl:sr-only': hasActions }">
                <tr>
                  <th v-for="column in view.columns" :key="column.key" class="px-2 py-1.5 font-medium">{{ column.label }}</th>
                  <th v-if="hasActions && !readOnly" class="px-2 py-1.5"><span class="sr-only">Actions</span></th>
                  <th v-if="view.link" class="w-10 px-2 py-1.5"><span class="sr-only">{{ view.link.label ?? "Open" }}</span></th>
                </tr>
              </thead>
              <tbody :class="{ '@max-2xl:block': hasActions }">
                <tr
                  v-for="item in visibleItems"
                  :key="itemId(item)"
                  class="border-t border-default"
                  :class="{ 'relative hover:bg-elevated': detail, '@max-2xl:flex @max-2xl:flex-wrap @max-2xl:items-center @max-2xl:gap-x-2 @max-2xl:py-3 @max-2xl:first:border-t-0 @max-2xl:first:pt-1': hasActions }"
                >
                  <td
                    v-for="column in view.columns"
                    :key="column.key"
                    class="px-2 py-2"
                    :title="operationCellTitle(item, column, hasActions)"
                    :class="[
                      hasActions ? 'align-middle wrap-anywhere @2xl:h-13 @max-2xl:p-0' : 'align-top break-words',
                      hasActions && {
                        '@max-2xl:order-1 @max-2xl:ml-auto': column.format === 'status',
                        '@2xl:w-3/10 @2xl:max-w-0 @max-2xl:order-2 @max-2xl:w-full': column.format === 'excerpt',
                        '@max-2xl:order-3 @max-2xl:mt-1': column.format === 'datetime',
                      },
                      { 'whitespace-nowrap text-muted tabular-nums': column.format === 'datetime', 'whitespace-nowrap': column.format === 'status' },
                    ]"
                  >
                    <!-- Above the row button, so a flip does not open the item. The first column names the row. -->
                    <ConsoleSwitch
                      v-if="column.format === 'switch'"
                      class="relative"
                      size="sm"
                      :model-value="operationValue(item, column.key) === true"
                      :disabled="readOnly || switching.has(itemId(item))"
                      :aria-label="`${column.label}: ${operationCell(item, view.columns[0] ?? column)}`"
                      @update:model-value="flip(item, column, $event === true)"
                    />
                    <component
                      :is="detail && column === openColumn ? 'button' : 'span'"
                      v-else
                      v-bind="detail && column === openColumn ? { type: 'button', class: 'rounded-md text-left after:absolute after:inset-0', onClick: () => selectRow(itemId(item)) } : {}"
                    >
                      <Status v-if="column.format === 'status' && operationStatus(item, column)" :tone="operationStatus(item, column)!.tone" :label="operationStatus(item, column)!.label" />
                      <span v-else-if="column.format === 'datetime' && operationTime(item, column)" class="relative"><ConsoleRelativeTime :value="operationTime(item, column)!" /></span>
                      <span v-else-if="hasActions && column.format === 'excerpt'" class="block truncate">{{ operationCell(item, column) }}</span>
                      <template v-else>{{ operationCell(item, column) }}</template>
                    </component>
                    <span v-if="column.secondary" class="block text-xs text-muted empty:hidden">{{ operationSecondary(item, column) }}</span>
                  </td>
                  <td v-if="hasActions && !readOnly" class="space-x-1.5 px-2 py-1 text-right whitespace-nowrap @2xl:w-px @max-2xl:order-4 @max-2xl:mt-1 @max-2xl:ml-auto @max-2xl:p-0">
                    <ConsolePopover v-if="actionCommand(item)" align="end" content-class="flex max-w-(--available-width) items-center gap-2 p-3">
                      <Button class="relative" data-variant="outline" data-size="xs" :aria-label="`CLI command for ${operationCell(item, view.columns[0]!)}`">
                        <span data-slot="label">CLI command</span>
                      </Button>
                      <template #content>
                        <code class="max-w-md text-xs whitespace-pre-wrap wrap-anywhere">{{ actionCommand(item) }}</code>
                        <CopyButton :value="actionCommand(item)" size="xs" aria-label="Copy command" @error="toast.error('Select the command and copy it manually.')" />
                      </template>
                    </ConsolePopover>
                    <!-- Above the row button, so an action does not open the item. -->
                    <Button
                      v-for="action in operationActions(item, view)"
                      :key="action.label"
                      class="relative"
                      :aria-label="`${action.label} ${operationCell(item, view.columns[0]!)}`"
                      data-variant="outline"
                      data-size="xs"
                      :disabled="acting.has(itemId(item))"
                      @click="ask(item, action)"
                    >
                      <span data-slot="label">{{ action.label }}</span>
                    </Button>
                  </td>
                  <td v-if="view.link" class="px-2 py-1 text-right align-top">
                    <!-- Above the row button, so the link still opens the page. One icon keeps the row on one line. -->
                    <ConsoleTooltip v-if="itemLink(item)" :text="view.link.label ?? 'Open'">
                      <a
                        data-slot="button"
                        class="relative"
                        :aria-label="view.link.label ?? 'Open'"
                        data-variant="ghost"
                        data-size="sm"
                        data-square
                        :href="itemLink(item)"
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
          <p v-if="view.notice" class="mt-auto pt-4 text-xs text-muted"><ConsoleCodeText :text="view.notice" /></p>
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
    <ConsoleOperationDetail
      v-if="detail?.kind === 'spec' && selectedItemId"
      ref="detailPanel"
      :id="selectedItemId"
      :detail="detail"
      :title="selectedItem && openColumn ? operationCell(selectedItem, openColumn) : ''"
      @close="selectedItemId = undefined"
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
