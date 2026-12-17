<script setup lang="ts">
import { consoleDayTime } from "../client/format";
import { Status } from "@vite-hub/ui";
import { computed } from "vue";
import { useRoute } from "vue-router";

import {
  consoleDocumentScheduleHint,
  consoleDocumentScheduleTone,
  consoleDocumentStates,
  consoleDocumentStateColor,
} from "../client/documents";
import { useConsoleDocumentSessions } from "../client/presence";
import { resolveConsoleRouteName } from "../console-route";
import { consoleSectionRouteName } from "../sections";
import ConsoleContentHeads from "./console-content-heads.vue";
import ConsoleDocumentSingletons from "./console-document-singletons.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePresenceAvatars from "./console-presence-avatars.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSetupHint from "./console-setup-hint.vue";

import type { ConsoleDocumentOverview, ConsoleDocumentScheduledChange, ConsoleDocumentsClient, ConsoleDocumentState } from "../client/documents";
import type { ConsoleDocumentCollection, ConsoleDocumentSetup } from "../definitions";
import ConsoleSection from "./console-section.vue";
import ConsoleStatGrid from "./console-stat-grid.vue";
import ConsoleState from "./console-state.vue";

const props = defineProps<{
  client: ConsoleDocumentsClient;
  collections: readonly ConsoleDocumentCollection[];
  error?: unknown;
  label: string;
  loading: boolean;
  overview?: ConsoleDocumentOverview;
  section: string;
  sitePages: readonly ConsoleDocumentCollection[];
  setup?: ConsoleDocumentSetup;
}>();

const emit = defineEmits<{ reload: [] }>();

const route = useRoute();

const byName = computed(() => new Map(props.collections.map(collection => [collection.name, collection])));
const { sessions: openSessions, of: sessionsOf, user: sessionUser } = useConsoleDocumentSessions({ client: props.client });
const openNow = computed(() => {
  const titles = new Map<string, string>();
  for (const entry of props.overview?.collections ?? []) {
    for (const change of entry.changes) titles.set(`${entry.name}/${change.id}`, change.title);
    for (const item of entry.scheduled) titles.set(`${entry.name}/${item.id}`, item.title);
  }
  const documents = new Map<string, { collection: ConsoleDocumentCollection, id: string, title: string }>();
  for (const session of openSessions.value) {
    const collection = byName.value.get(session.collection);
    const key = `${session.collection}/${session.id}`;
    if (session.self || !collection || documents.has(key)) continue;
    documents.set(key, { collection, id: session.id, title: titles.get(key) ?? (collection.kind === "singleton" ? collection.label : session.id) });
  }
  return [...documents.values()];
});
const totals = computed(() => {
  const totals: Record<ConsoleDocumentState, number> = { draft: 0, changed: 0, published: 0, deleted: 0 };
  for (const entry of props.overview?.collections ?? []) {
    for (const state of consoleDocumentStates) totals[state] += entry.states[state];
  }
  return totals;
});
const stats = computed(() => (["draft", "changed", "published", "deleted"] as const).map(state => ({
  value: totals.value[state],
  label: { changed: "Changed", deleted: "Deleted", draft: "Drafts", published: "Published" }[state],
  state,
})));
const scheduled = computed(() => (props.overview?.collections ?? [])
  .flatMap(entry => (entry.scheduled ?? []).map(item => ({ item, collection: byName.value.get(entry.name) })))
  .filter((entry): entry is { item: ConsoleDocumentScheduledChange, collection: ConsoleDocumentCollection } => Boolean(entry.collection))
  .sort((left, right) => left.item.schedule.at.localeCompare(right.item.schedule.at)));
const scheduleStatus = { failed: "Failed", overdue: "Overdue", pending: "Scheduled" } as const;

const activity = computed(() => {
  const today = new Date();
  const midnight = (offset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset).getTime();
  const monday = (today.getDay() + 6) % 7;
  const periods = [
    { label: "Today", since: midnight(0) },
    { label: "Yesterday", since: midnight(1) },
    { label: "This week", since: midnight(monday) },
    { label: "Last week", since: midnight(monday + 7) },
  ];
  return Map.groupBy(props.overview?.activity ?? [], entry => {
    const time = Date.parse(entry.createdAt);
    return periods.find(period => time >= period.since)?.label ?? "Earlier";
  });
});
const firstLoad = computed(() => props.loading && !props.overview);
const failed = computed(() => Boolean(props.error) && !props.loading && !props.overview);
const noAccess = computed(() => !props.collections.length ? props.setup?.access : undefined);

function mainRouteName(): string {
  return resolveConsoleRouteName(route.name, consoleSectionRouteName(props.section));
}

function documentRoute(collection: string, id: string) {
  return { name: mainRouteName(), params: { collection, document: id.split("/") }, query: {} };
}

const activityTypes = new Map([
  ["publish", { icon: "i-lucide-arrow-up-to-line", verb: "published" }],
  ["remove", { icon: "i-lucide-trash-2", verb: "deleted" }],
  ["restore", { icon: "i-lucide-history", verb: "restored" }],
  ["save", { icon: "i-lucide-pen-line", verb: "edited" }],
]);

function collectionLabel(name: string): string {
  return byName.value.get(name)?.label ?? name;
}
</script>

<template>
  <ConsolePageHeader :class="{ 'lg:hidden': !setup?.sourceHeadsOnly }" :title="setup?.sourceHeadsOnly ? 'Content' : label" :toggle="!setup?.sourceHeadsOnly" />

  <div class="min-h-0 flex-1 overflow-y-auto" :aria-busy="loading">
    <div v-if="setup?.sourceHeadsOnly" class="vitehub-console-page grid">
      <ConsoleContentHeads />
    </div>
    <div v-else class="@container grid w-full max-w-[78rem] grid-cols-1 gap-8 px-6 pt-8 pb-16 sm:px-12 sm:pt-12">
      <ConsoleState v-if="failed" class="py-6" :error="error" title="Couldn't load the overview" :retry="() => emit('reload')" />

      <!-- Counts: the numbers lead and the labels follow quietly. -->
      <section v-else aria-label="Documents by state">
        <div data-slot="body">
          <ConsoleStatGrid :items="stats" size="lg" :columns="4">
            <template #label="{ item }"><Status :tone="consoleDocumentStateColor(item.state)" :label="item.label" /></template>
            <template #value="{ item }">
              <!-- The height of the 24px count, so the card keeps its height when the counts arrive. -->
              <div v-if="firstLoad" data-slot="skeleton" aria-hidden="true" class="my-1 h-6 w-10" />
              <span v-else :class="item.value ? '' : 'text-dimmed'">{{ item.value }}</span>
            </template>
          </ConsoleStatGrid>
        </div>
      </section>

      <div v-if="!failed" class="grid grid-cols-1 items-start gap-8 @min-[46rem]:grid-cols-[minmax(0,1fr)_minmax(0,40%)]">
        <div class="grid grid-cols-1 gap-8" :class="{ 'order-last': !sitePages.length }">
          <ConsoleSection v-if="sitePages.length" title="Pages">
            <ConsoleDocumentSingletons compact :singletons="sitePages" :overview="overview" :section="section" />
          </ConsoleSection>
          <ConsoleSection v-if="openNow.length" title="Open now" :count="openNow.length">
            <ul class="-mx-3 divide-y divide-default border-y border-default">
              <li v-for="entry in openNow.slice(0, 12)" :key="`${entry.collection.name}/${entry.id}`">
                <RouterLink :to="documentRoute(entry.collection.name, entry.id)" class="flex h-11 items-center gap-3 px-3 hover:bg-elevated">
                  <span class="min-w-0 flex-1 truncate text-sm text-highlighted">{{ entry.title }}</span>
                  <span class="hidden truncate text-xs text-dimmed sm:inline">{{ entry.collection.label }}</span>
                  <ConsolePresenceAvatars :sessions="sessionsOf(entry.collection.name, entry.id)" :user="sessionUser" />
                </RouterLink>
              </li>
            </ul>
          </ConsoleSection>

          <ConsoleSection v-if="scheduled.length" title="Scheduled" :count="scheduled.length">
            <div v-if="setup?.schedule" class="text-xs text-muted"><ConsoleSetupHint :hint="setup.schedule" /></div>
            <ul class="-mx-3 divide-y divide-default border-y border-default">
              <li v-for="entry in scheduled.slice(0, 12)" :key="`${entry.collection.name}/${entry.item.id}`">
                <RouterLink
                  :to="documentRoute(entry.collection.name, entry.item.id)"
                  class="vitehub-dashboard-row"
                  :title="consoleDocumentScheduleHint(entry.item.schedule, setup)"
                >
                  <Status class="vitehub-dashboard-row__status" :tone="consoleDocumentScheduleTone(entry.item.schedule)" :label="scheduleStatus[entry.item.schedule.status]" />
                  <span class="vitehub-dashboard-row__title flex items-center gap-2">
                    <span class="truncate">{{ entry.item.title }}</span>
                    <ConsolePresenceAvatars :sessions="sessionsOf(entry.collection.name, entry.item.id)" :user="sessionUser" variant="row" />
                  </span>
                  <span class="vitehub-dashboard-row__meta">{{ entry.collection.label }}</span>
                  <time class="vitehub-dashboard-row__time" :datetime="entry.item.schedule.at">{{ consoleDayTime(entry.item.schedule.at) }}</time>
                </RouterLink>
              </li>
            </ul>
            <p v-if="scheduled.length > 12" class="text-xs text-dimmed tabular-nums">And {{ scheduled.length - 12 }} more. Each collection's Scheduled tab lists all of them.</p>
          </ConsoleSection>
          <ConsoleContentHeads v-if="section === 'content'" />
        </div>
        <ConsoleSection title="Recent activity">
          <div v-if="firstLoad" class="grid gap-3">
            <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="h-9" />
          </div>
          <ConsoleEmpty v-else-if="noAccess" icon="i-lucide-lock" title="No one can read documents yet">
            <template #description><ConsoleSetupHint :hint="noAccess" /></template>
          </ConsoleEmpty>
          <ConsoleEmpty
            v-else-if="!collections.length"
            icon="i-lucide-folder-lock"
            title="No collections you can read"
            description="Ask an admin for read access to a collection."
          />
          <ConsoleEmpty v-else-if="!overview?.activity.length" icon="i-lucide-history" title="No activity yet" description="Saves and publishes show here." />
          <div v-for="[period, entries] in activity" v-else :key="period" class="grid gap-3">
            <h3 class="text-xs font-medium text-muted">{{ period }}</h3>
            <ol class="grid">
              <li v-for="entry in entries" :key="entry.id" class="relative grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 pt-1 pb-3 ps-8 before:absolute before:start-2.5 before:top-6 before:-bottom-1 before:border-s before:border-default last:before:hidden">
                <span aria-hidden="true" class="absolute start-0 top-1 flex size-5 items-center justify-center rounded-full bg-elevated" :class="entry.action === 'publish' ? 'text-success' : 'text-muted'">
                  <Icon :name="activityTypes.get(entry.action)?.icon ?? 'i-lucide-pen-line'" class="size-3" />
                </span>
                <p class="min-w-0 text-[13px] wrap-anywhere text-muted" :title="entry.documents.length === 1 ? collectionLabel(entry.documents[0]!.collection) : entry.documents.map(document => document.title).join(', ')">
                  <span :class="entry.author ? 'font-medium text-highlighted' : ''">{{ entry.author ?? "Someone" }}</span>
                  {{ activityTypes.get(entry.action)?.verb ?? "changed" }}
                  <template v-if="entry.documents.length === 1">
                    <RouterLink
                      v-if="entry.action !== 'remove'"
                      :to="documentRoute(entry.documents[0]!.collection, entry.documents[0]!.id)"
                      class="text-highlighted underline decoration-(--ui-border-accented) underline-offset-2 hover:decoration-(--muted-foreground)"
                    >{{ entry.documents[0]!.title }}</RouterLink>
                    <span v-else class="text-highlighted">{{ entry.documents[0]!.title }}</span>
                  </template>
                  <span v-else class="text-highlighted">{{ entry.documents.length }} documents</span>
                </p>
                <span class="text-xs whitespace-nowrap text-dimmed tabular-nums"><ConsoleRelativeTime :value="entry.createdAt" /></span>
              </li>
            </ol>
          </div>
        </ConsoleSection>
      </div>
    </div>
  </div>
</template>

<style>
/*
 * A row of the overview lists: status, title, collection, and time on one 44px line on wide screens. On a phone the
 * title takes the first line and the rest follows on a quiet second line, so titles are not cut to a few letters.
 */
.vitehub-dashboard-row {
  align-items: center;
  column-gap: 0.75rem;
  display: grid;
  grid-template-areas: "title title time" "status meta meta";
  grid-template-columns: auto minmax(0, 1fr) auto;
  min-height: 2.75rem;
  min-width: 0;
  padding: 0.5rem 0.75rem;
  row-gap: 0.125rem;
}

.vitehub-dashboard-row:hover {
  background: var(--muted);
}

.vitehub-dashboard-row__status { grid-area: status; }

.vitehub-dashboard-row__title {
  color: var(--foreground);
  font-size: 0.875rem;
  grid-area: title;
  line-height: 1.25rem;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vitehub-dashboard-row__meta {
  color: var(--ui-text-dimmed);
  font-size: 0.75rem;
  grid-area: meta;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vitehub-dashboard-row__time {
  color: var(--muted-foreground);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  grid-area: time;
  text-align: end;
  white-space: nowrap;
}

@media (min-width: 640px) {
  .vitehub-dashboard-row {
    grid-template-areas: "status title meta time";
    grid-template-columns: 5rem minmax(0, 1fr) auto 6rem;
    padding-block: 0;
  }
}
</style>
