<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { useAsyncOptions } from "@ui-sdk/vue/async-options";
import { Select, SelectContent, SelectEmpty, SelectInput, SelectItem, SelectItemIndicator, SelectList, SelectTrigger, SelectValue } from "@ui-sdk/vue/select";
import { computed, ref, useTemplateRef, watch } from "vue";

import { useConsoleReferences } from "../client/references";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";

import type { ConsoleReferenceTarget } from "../client/references";

const props = defineProps<{
  collection: string;
  disabled?: boolean;
  inputId: string;
  invalid?: boolean;
  label: string;
  multiple?: boolean;
  required?: boolean;
}>();

const model = defineModel<unknown>();
const references = useConsoleReferences();

const ids = computed(() => {
  const values = props.multiple ? (Array.isArray(model.value) ? model.value : []) : [model.value];
  return values.filter((id): id is string => String(id) === id && id !== "");
});
const titles = ref(new Map<string, string | null>());
const pending = new Set<string>();
const missing = (id: string) => titles.value.get(id) === null;
const readable = (id: string) => typeof titles.value.get(id) === "string";
const title = (id: string) => titles.value.get(id) ?? id;

watch(ids, (current) => {
  if (!references) return;
  for (const id of current) {
    if (titles.value.has(id) || pending.has(id)) continue;
    pending.add(id);
    void references.title(props.collection, id).catch(() => undefined).then((found) => {
      pending.delete(id);
      if (found !== undefined && !titles.value.has(id)) titles.value.set(id, found);
    });
  }
}, { immediate: true });

const query = ref("");
let nextCursor: string | null = null;
const { state: results, setQuery, reload, loadMore } = useAsyncOptions<ConsoleReferenceTarget>(
  async (search, { page, signal }) => {
    if (!references) return [];
    const result = await references.search(props.collection, search, page ? nextCursor ?? undefined : undefined);
    if (!signal.aborted) nextCursor = result.nextCursor;
    return { items: result.items, hasMore: Boolean(result.nextCursor) };
  },
  { debounce: 150 },
);
const items = computed(() => results.value.items.map(item => ({ label: item.title, value: item.id })));

function onOpen(open: boolean): void {
  if (open) reload();
}

function onQuery(next: string): void {
  query.value = next;
  setQuery(next);
}

function remember(value: string | string[] | null): void {
  const found = results.value.items.filter(item => value === item.id || (Array.isArray(value) && value.includes(item.id)));
  for (const item of found) titles.value.set(item.id, item.title);
}

function choose(value: string | string[] | null): void {
  remember(value);
  if (props.multiple) model.value = Array.isArray(value) ? value : [];
  else model.value = String(value) === value ? value : undefined;
}

function remove(id: string): void {
  model.value = ids.value.filter(entry => entry !== id);
}

const trigger = useTemplateRef<{ $el: HTMLElement }>("trigger");
const searchInput = useTemplateRef<{ $el: HTMLElement }>("searchInput");
const moreButton = useTemplateRef<{ $el: HTMLElement }>("moreButton");
const container = computed(() => trigger.value?.$el.closest('[role="dialog"], [role="alertdialog"], dialog') ?? trigger.value?.$el.ownerDocument.body);
const noun = computed(() => props.label.toLowerCase());
const single = computed(() => (props.multiple ? undefined : ids.value[0]));

function showMore(): void {
  searchInput.value?.$el.focus();
  loadMore();
}

function tabBetweenSearchAndMore(event: KeyboardEvent): void {
  const search = searchInput.value?.$el;
  const more = moreButton.value?.$el;
  if (!search || !more || event.target !== (event.shiftKey ? more : search)) return;
  event.preventDefault();
  event.stopPropagation();
  (event.shiftKey ? search : more).focus();
}

function clear(): void {
  model.value = undefined;
  trigger.value?.$el.focus();
}
</script>

<template>
  <ConsoleInput
    v-if="!references"
    :id="inputId"
    :model-value="ids.join(', ')"
    class="w-full font-mono"
    variant="ghost"
    placeholder="Empty"
    readonly
  />
  <div v-else :class="multiple ? 'grid min-w-0 gap-px py-1' : 'flex min-w-0 items-center gap-1'">
    <template v-if="multiple">
      <div v-for="id in ids" :key="id" data-console="reference-row" class="group flex h-8 min-w-0 items-center gap-2 rounded-md px-2.5 hover:bg-elevated/50">
        <Icon :name="missing(id) ? 'i-lucide-triangle-alert' : 'i-lucide-file-text'" class="size-3.5 shrink-0" :class="missing(id) ? 'text-warning' : 'text-dimmed'" aria-hidden="true" />
        <span v-if="!readable(id)" class="min-w-0 truncate font-mono text-xs text-highlighted">{{ id }}</span>
        <RouterLink v-else :to="references.location(collection, id)" class="min-w-0 truncate text-sm text-highlighted hover:underline">{{ title(id) }}</RouterLink>
        <span v-if="missing(id)" class="shrink-0 text-xs text-warning">Missing</span>
        <Button v-if="!disabled" class="ms-auto shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" :aria-label="`Remove ${title(id)}`" data-variant="ghost" data-size="xs" data-square @click="remove(id)"><Icon name="i-lucide-x" data-slot="leadingIcon" /></Button>
      </div>
    </template>
    <Select
      :value="multiple ? ids : single ?? null"
      :query
      :items
      :item-to-label="title"
      :multiple="Boolean(multiple)"
      :filter="false"
      :status="results.status"
      :disabled="disabled || undefined"
      :container
      :placeholder="disabled ? 'Empty' : multiple ? `Add ${noun}…` : `Choose ${noun}…`"
      @update:value="choose"
      @update:query="onQuery"
      @open-change="onOpen"
    >
      <SelectTrigger
        :id="inputId"
        ref="trigger"
        data-console="select-trigger"
        data-size="sm"
        data-variant="ghost"
        :data-invalid="invalid || undefined"
        :class="multiple ? 'w-full' : 'min-w-0 flex-1'"
        :aria-invalid="invalid ? 'true' : undefined"
      >
        <span v-if="multiple" data-console="select-value" class="text-dimmed">{{ disabled && !ids.length ? 'Empty' : `Add ${noun}…` }}</span>
        <SelectValue v-else data-console="select-value" />
        <span data-console="select-trailing"><Icon name="i-lucide-chevron-down" data-console="select-trailing-icon" /></span>
      </SelectTrigger>
      <SelectContent data-console="select-content" data-size="sm" data-search="" side="bottom" align="start" :side-offset="8" :collision-padding="8" @keydown.tab.capture="tabBetweenSearchAndMore">
        <SelectInput ref="searchInput" data-console="select-search" :placeholder="`Search ${collection}…`" :aria-label="`Search ${collection}`" />
        <SelectEmpty data-console="select-empty">{{ results.status === 'loading' ? 'Loading…' : results.status === 'error' ? (query ? 'Search failed. Clear the search to browse.' : `Couldn't load ${collection}.`) : 'No documents' }}</SelectEmpty>
        <SelectList data-console="select-viewport">
          <div v-if="items.length" data-console="select-group">
            <SelectItem v-for="item in items" :key="item.value" data-console="select-item" :value="item.value" :label="item.label">
              <span data-console="select-item-wrapper">
                <span data-console="select-item-label">{{ item.label }}</span>
                <span v-if="item.label !== item.value" data-console="select-item-description">{{ item.value }}</span>
              </span>
              <span data-console="select-item-trailing">
                <SelectItemIndicator><Icon name="i-lucide-check" data-console="select-item-icon" /></SelectItemIndicator>
              </span>
            </SelectItem>
          </div>
        </SelectList>
        <Button v-if="results.hasMore" ref="moreButton" type="button" class="m-1" data-variant="ghost" data-size="sm" :aria-disabled="results.status === 'loading' || undefined" @keydown.enter.stop @keydown.space.stop @click="showMore">
          {{ results.status === 'loading' ? 'Loading…' : results.status === 'error' ? 'Try again' : 'Load more' }}
        </Button>
      </SelectContent>
    </Select>
    <template v-if="single">
      <span v-if="missing(single)" class="flex shrink-0 items-center gap-1 pe-1.5 text-xs text-warning">
        <Icon name="i-lucide-triangle-alert" class="size-3.5" aria-hidden="true" />Missing
      </span>
      <RouterLink
        v-else-if="readable(single)"
        :to="references.location(collection, single)"
        class="grid size-7 shrink-0 place-items-center rounded-md text-dimmed hover:bg-elevated hover:text-highlighted"
        :aria-label="`Open ${title(single)}`"
      >
        <Icon name="i-lucide-arrow-up-right" class="size-3.5" aria-hidden="true" />
      </RouterLink>
      <Button v-if="!required && !disabled" type="button" :aria-label="`Clear ${noun}`" data-variant="ghost" data-size="xs" data-square @click="clear">
        <Icon name="i-lucide-x" data-slot="leadingIcon" />
      </Button>
    </template>
  </div>
</template>
