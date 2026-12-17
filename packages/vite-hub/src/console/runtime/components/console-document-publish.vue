<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Status } from "@vite-hub/ui";
import { computed, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import {
  consoleDocumentStateColor,
  consoleDocumentStateLabel,
  consoleErrorMessage,
  consoleFixFieldsLabel,
  consolePublishedConflicts,
  consolePublishMismatches,
} from "../client/documents";
import { useConsoleMediaPicker } from "../client/media";
import { publishConsoleDocumentChanges } from "../client/publish";
import { consoleReviewBody, consoleReviewChanges, consoleReviewText } from "../client/publish-review";
import { describeConsoleSchemaFields } from "../client/schema-form";
import { useConsoleToast } from "../client/toast";
import { resolveConsoleRouteName } from "../console-route";
import { consoleSectionRouteName } from "../sections";
import ConsoleCheckbox from "./console-checkbox.vue";
import ConsoleEmpty from "./console-empty.vue";
import Icon from "./console-icon.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleState from "./console-state.vue";

import type { ConsoleDocument, ConsoleDocumentOverview, ConsoleDocumentPendingChange, ConsoleDocumentsClient } from "../client/documents";
import type { ConsoleReviewChange } from "../client/publish-review";
import type { ConsoleDocumentCollection } from "../definitions";

interface Entry { change: ConsoleDocumentPendingChange, collection: ConsoleDocumentCollection }

const props = defineProps<{
  client: ConsoleDocumentsClient;
  collections: readonly ConsoleDocumentCollection[];
  error?: unknown;
  loading: boolean;
  overview?: ConsoleDocumentOverview;
  section: string;
}>();

const emit = defineEmits<{ changed: [], reload: [] }>();

const route = useRoute();
const router = useRouter();
const toast = useConsoleToast();
const picker = useConsoleMediaPicker();
const publishing = ref(false);
const selectedVersions = shallowRef<Set<string>>();
const versions = shallowRef(new Map<string, { after: ConsoleDocument | null, before: ConsoleDocument | null } | "failed">());

const entries = computed(() => (props.overview?.collections ?? [])
  .flatMap(entry => entry.changes.map(change => ({ change, collection: props.collections.find(collection => collection.name === entry.name) })))
  .filter((entry): entry is Entry => Boolean(entry.collection))
  .sort((left, right) => (right.change.updatedAt ?? "").localeCompare(left.change.updatedAt ?? "")));
const canPublish = (entry: Entry) => entry.collection.access.publish && !entry.change.issues;
const publishable = computed(() => entries.value.filter(canPublish));
watch(publishable, (list) => {
  if (!props.overview || !props.collections.length) return;
  const previous = selectedVersions.value;
  selectedVersions.value = new Set(list.map(version).filter(id => !previous || previous.has(id)));
}, { immediate: true });
const selected = computed(() => publishable.value.filter(entry => selectedVersions.value?.has(version(entry))));
const firstLoad = computed(() => props.loading && !props.overview);
const failed = computed(() => Boolean(props.error) && !props.loading && !props.overview);

function key(entry: Entry): string {
  return `${entry.collection.name}\u0000${entry.change.id}`;
}

function version(entry: Entry): string {
  return `${key(entry)}\u0000${entry.change.digest}`;
}

function mainRouteName(): string {
  return resolveConsoleRouteName(route.name, consoleSectionRouteName(props.section));
}

const dashboard = computed(() => ({ name: mainRouteName(), params: { collection: "", document: [] }, query: {} }));

function documentRoute(entry: Entry) {
  return { name: mainRouteName(), params: { collection: entry.collection.name, document: entry.collection.kind === "singleton" ? [] : entry.change.id.split("/") }, query: {} };
}

function editor(entry: Entry): string | undefined {
  return props.overview?.activity.find(item => item.action === "save" && item.documents.some(document => document.collection === entry.collection.name && document.id === entry.change.id))?.author;
}

async function load(entry: Entry): Promise<void> {
  const id = version(entry);
  const loaded = await Promise.all([
    entry.change.state === "draft" ? null : props.client.get(entry.collection.name, entry.change.id, "published"),
    props.client.get(entry.collection.name, entry.change.id),
  ]).then(async ([before, after]) => {
    const components = entry.collection.components;
    if (!components?.length || before?.body === after?.body) return { before, after };
    const readable = async (doc: ConsoleDocument | null) => doc && { ...doc, body: await consoleReviewBody(doc.body, components) };
    const [left, right] = await Promise.all([readable(before), readable(after)]);
    return (left?.body ?? "") === (right?.body ?? "") ? { before, after } : { before: left, after: right };
  }).catch(() => "failed" as const);
  versions.value = new Map(versions.value).set(id, loaded);
}

const requested = new Set<string>();
watch(entries, (list) => {
  for (const entry of list) {
    if (entry.change.state === "deleted" || requested.has(version(entry))) continue;
    requested.add(version(entry));
    void load(entry);
  }
}, { immediate: true });

const clip = (text: string) => (text.length > 280 ? `${text.slice(0, 280).trimEnd()}…` : text);

const reviews = computed(() => new Map(entries.value.map((entry): [string, ConsoleReviewChange[] | "failed" | undefined] => {
  const loaded = versions.value.get(version(entry));
  if (!loaded || loaded === "failed") return [key(entry), loaded];
  const changes = consoleReviewChanges(describeConsoleSchemaFields(entry.collection.schema), loaded.before?.data, loaded.after?.data);
  const before = loaded.before?.body.trim() ?? "";
  const after = loaded.after?.body.trim() ?? "";
  if (before && after && before !== after) changes.push({ kind: "text", label: "Body", parts: consoleReviewText(before, after) });
  else if (before !== after) changes.push({ after: clip(after), before: clip(before), kind: "value", label: "Body" });
  return [key(entry), changes];
})));

function select(entry: Entry, checked: boolean): void {
  const next = new Set(selectedVersions.value);
  if (checked) next.add(version(entry));
  else next.delete(version(entry));
  selectedVersions.value = next;
}

const image = (src: string) => (/\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(src) ? picker?.resolveSrc?.(src) ?? src : undefined);
const fileName = (src: string) => src.slice(src.lastIndexOf("/") + 1);
const count = (total: number) => (total === 1 ? "1 change" : `${total} changes`);

async function publish(): Promise<void> {
  const targets = selected.value;
  if (publishing.value || !targets.length) return;
  publishing.value = true;
  try {
    const published = await publishConsoleDocumentChanges(props.client, targets.map(entry => ({ collection: entry.collection.name, change: entry.change })));
    if (published) toast.show({ title: published === 1 ? "Change published" : `${published} changes published` });
    emit("changed");
    if (targets.length === entries.value.length) await router.push(dashboard.value);
  }
  catch (publishError) {
    const moved = consolePublishMismatches(publishError);
    const site = consolePublishedConflicts(publishError);
    if (site?.length) toast.error(`${site.length === 1 ? "1 document" : `${site.length} documents`} also changed on the site. Open ${site.length === 1 ? "it" : "each one"} to compare, then publish again.`);
    else if (moved) toast.error(moved.length === 1 ? "A draft changed after this page loaded. Check it below and publish again." : `${moved.length} drafts changed after this page loaded. Check them below and publish again.`);
    else toast.error(`Couldn't publish. ${consoleErrorMessage(publishError, "Try again.")}`, { label: "Retry", onClick: publish });
    emit("changed");
  }
  finally {
    publishing.value = false;
  }
}
</script>

<template>
  <ConsolePageHeader title="Review changes" :back="{ label: 'Overview', to: dashboard }">
    <template #right>
      <span v-if="selected.length < publishable.length" class="hidden text-xs text-muted tabular-nums sm:inline">{{ selected.length }} of {{ publishable.length }} selected</span>
      <Button v-if="publishable.length" data-variant="solid" data-size="sm" :disabled="publishing || !selected.length" :aria-busy="publishing || undefined" @click="publish">
        <Icon v-if="publishing" name="i-lucide-loader-circle" data-slot="spinner" />
        <span data-slot="label">{{ selected.length ? `Publish ${count(selected.length)}` : "Publish" }}</span>
      </Button>
    </template>
  </ConsolePageHeader>

  <div class="min-h-0 flex-1 overflow-y-auto" :aria-busy="loading">
    <div class="vitehub-console-page mx-auto grid w-full max-w-3xl grid-cols-1 gap-4">
      <ConsoleState v-if="failed" class="py-6" :error="error" title="Couldn't load the changes" :retry="() => emit('reload')" />
      <template v-else-if="firstLoad">
        <div v-for="index in 2" :key="index" data-slot="skeleton" aria-hidden="true" class="h-32" />
      </template>
      <ConsoleEmpty
        v-else-if="!entries.length"
        icon="i-lucide-circle-check"
        title="Everything is published"
        description="Drafts and edits show here until someone publishes them."
        :actions="[{ label: 'Open Overview', color: 'neutral', variant: 'outline', to: dashboard }]"
      />
      <template v-else>
        <p v-if="publishable.length" class="text-[13px] text-pretty text-muted">
          Publishing makes these changes on the site. Untick a document to leave it for later.
        </p>
        <article
          v-for="entry in entries"
          :key="key(entry)"
          class="vitehub-review rounded-lg border border-default"
          :class="{ 'is-new': entry.change.state === 'draft', 'is-excluded': canPublish(entry) && !selectedVersions?.has(version(entry)) }"
          :aria-label="entry.change.title"
        >
          <header class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <ConsoleCheckbox
              v-if="canPublish(entry)"
              :model-value="selectedVersions?.has(version(entry))"
              :aria-label="`Publish ${entry.change.title}`"
              @update:model-value="select(entry, $event)"
            />
            <Status :tone="consoleDocumentStateColor(entry.change.state)" :label="consoleDocumentStateLabel(entry.change.state)" />
            <RouterLink
              v-if="entry.change.state !== 'deleted'"
              :to="documentRoute(entry)"
              class="min-w-0 truncate rounded-sm text-sm font-medium text-highlighted underline-offset-2 hover:underline"
            >{{ entry.change.title }}</RouterLink>
            <span v-else class="min-w-0 truncate text-sm font-medium text-muted line-through decoration-(--ui-text-dimmed)">{{ entry.change.title }}</span>
            <span v-if="entry.collection.kind !== 'singleton'" class="truncate text-xs text-dimmed">{{ entry.collection.label }}</span>
            <span class="ms-auto flex shrink-0 items-center gap-2 text-xs text-dimmed">
              <RouterLink v-if="entry.change.issues" :to="documentRoute(entry)" class="text-(--ui-error) underline-offset-2 hover:underline">{{ consoleFixFieldsLabel(entry.change.issues) }}</RouterLink>
              <span v-else-if="!entry.collection.access.publish">An editor publishes this</span>
              <span v-if="editor(entry)">{{ editor(entry) }}</span>
              <ConsoleRelativeTime v-if="entry.change.updatedAt" :value="entry.change.updatedAt" />
            </span>
          </header>

          <div class="border-t border-default">
            <p v-if="entry.change.state === 'deleted'" class="px-3 py-2.5 text-[13px] text-muted">Publishing removes this document from the site.</p>
            <div v-else-if="!reviews.get(key(entry))" data-slot="skeleton" aria-hidden="true" class="m-3 h-10" />
            <p v-else-if="reviews.get(key(entry)) === 'failed'" class="flex items-center gap-2 px-3 py-2.5 text-[13px] text-muted">
              Couldn't load what changed.
              <Button data-variant="outline" data-size="xs" @click="load(entry)"><span data-slot="label">Try again</span></Button>
            </p>
            <p v-else-if="!reviews.get(key(entry))!.length" class="px-3 py-2.5 text-[13px] text-muted">No field changed. The file differs only in how it is written.</p>
            <dl v-else class="divide-y divide-default">
              <div
                v-for="change in (reviews.get(key(entry)) as ConsoleReviewChange[])"
                :key="change.label"
                class="grid grid-cols-1 gap-x-4 gap-y-1 px-3 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)]"
              >
                <dt class="text-xs/5 text-muted">{{ change.label }}</dt>
                <dd class="min-w-0 text-[13px]/5 text-default">
                  <p v-if="change.kind === 'text'" class="break-words whitespace-pre-wrap">
                    <template v-for="(part, index) in change.parts" :key="index">
                      <del v-if="part.kind === 'removed'" class="vitehub-review__removed">{{ part.text }}</del>
                      <ins v-else-if="part.kind === 'added'" class="vitehub-review__added">{{ part.text }}</ins>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </p>
                  <p v-else-if="change.kind === 'value'" class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <template v-if="change.before">
                      <del class="vitehub-review__removed">{{ change.before }}</del>
                      <Icon name="i-lucide-arrow-right" class="size-3.5 shrink-0 text-dimmed" aria-label="changes to" />
                    </template>
                    <ins v-if="change.after" class="vitehub-review__added break-words whitespace-pre-wrap">{{ change.after }}</ins>
                    <span v-else class="text-dimmed">Empty</span>
                  </p>
                  <div v-else-if="change.kind === 'media'" class="grid max-w-xl grid-cols-2 gap-3">
                    <figure v-for="(src, index) in [change.before, change.after]" :key="index" class="grid min-w-0 content-start gap-1">
                      <figcaption class="text-xs font-medium text-muted">{{ index ? "After" : "Before" }}</figcaption>
                      <template v-if="src">
                        <img v-if="image(src)" :src="image(src)" :alt="fileName(src)" class="aspect-video w-full rounded-md bg-elevated object-contain ring ring-default" loading="lazy" decoding="async">
                        <span class="truncate text-xs text-dimmed">{{ fileName(src) }}</span>
                      </template>
                      <span v-else class="text-dimmed">{{ index ? "Removed" : "Empty" }}</span>
                    </figure>
                  </div>
                  <ul v-else class="grid gap-1">
                    <li v-for="item in change.removed" :key="`-${item}`"><del class="vitehub-review__removed">{{ item }}</del></li>
                    <li v-for="item in change.added" :key="`+${item}`"><ins class="vitehub-review__added">{{ item }}</ins></li>
                  </ul>
                </dd>
              </div>
            </dl>
          </div>
        </article>
      </template>
    </div>
  </div>
</template>

<style>
/*
 * A changed value reads as the field does in the editor, with the new words on a green tint and the old ones struck
 * through on a red tint. The tints are 14% of the status colors, so the text keeps its contrast in both themes.
 */
.vitehub-review__added,
.vitehub-review__removed {
  border-radius: 0.1875rem;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.vitehub-review__added {
  background: color-mix(in oklab, var(--ui-success) 14%, transparent);
  text-decoration: none;
}

.vitehub-review__removed + .vitehub-review__added {
  margin-inline-start: 0.25em;
}

.vitehub-review__removed {
  background: color-mix(in oklab, var(--ui-error) 14%, transparent);
  color: var(--muted-foreground);
  text-decoration: line-through;
  text-decoration-color: color-mix(in oklab, var(--ui-error) 55%, transparent);
}

/* A new document has no published version, so nothing in it is a change. */
.vitehub-review.is-new .vitehub-review__added {
  background: none;
}

.vitehub-review.is-excluded > div {
  opacity: 0.5;
}
</style>
