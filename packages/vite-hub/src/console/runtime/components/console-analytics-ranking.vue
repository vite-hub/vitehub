<script setup lang="ts" generic="T extends ConsoleAnalyticsField | 'name'">
/*
 * One ranking of Analytics, such as the top pages. The bar behind each row is its share of the highest one. A click on a
 * row filters the page by it. The list keeps its rows while the next ones load, and its height for a full list, so
 * nothing moves.
 */
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";

import type { ConsoleAnalyticsField, ConsoleAnalyticsRow } from "../client/analytics";
import { analyticsGroupLabel, isAnalyticsUnsupported, readAnalytics } from "../client/analytics";
import { consoleNumber } from "../client/format";
import ConsoleSection from "./console-section.vue";
import ConsoleState from "./console-state.vue";
import ConsoleTabs from "./console-tabs.vue";

const props = defineProps<{
  fields: ReadonlyArray<{ label: string; value: T }>;
  input: Record<string, unknown>;
  title: string;
  valueLabel: string;
}>();
const emit = defineEmits<{ pick: [field: T, value: string] }>();

const shortList = 8;
const longList = 100;
const field = shallowRef<T>(props.fields[0]!.value);
const limit = ref(shortList);
const rows = ref<ConsoleAnalyticsRow[]>();
const shownField = shallowRef<T>(field.value);
const error = ref<unknown>();
const loading = ref(true);
let request: AbortController | undefined;

const peak = computed(() => Math.max(1, ...(rows.value ?? []).map(row => row.value)));
const items = computed(() => (rows.value ?? []).map(({ group = null, value }) => ({ group, label: analyticsGroupLabel(shownField.value, group), value })));

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  const by = field.value;
  try {
    const next = await readAnalytics({ ...props.input, by, limit: limit.value }, controller.signal);
    if (controller.signal.aborted) return;
    rows.value = next;
    shownField.value = by;
    error.value = undefined;
  } catch (cause) {
    if (controller.signal.aborted) return;
    rows.value = undefined;
    error.value = cause;
  }
  loading.value = false;
}

watch([() => JSON.stringify(props.input), field, limit], () => void load(), { immediate: true });
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <ConsoleSection :title="title" :aria-busy="loading">
    <template #actions>
      <ConsoleTabs v-if="fields.length > 1" v-model="field" :items="[...fields]" segmented size="xs" :aria-label="`${title} by`" />
      <span v-else class="flex h-7 items-center text-xs text-dimmed">{{ valueLabel }}</span>
    </template>
    <p v-if="isAnalyticsUnsupported(error)" class="min-h-71 text-sm text-muted">The driver of this app cannot show this list.</p>
    <ConsoleState v-else-if="error" compact :error="error" :title="`Could not load ${title.toLowerCase()}`" :retry="load" />
    <div v-else class="vh-ranking min-h-71 content-start transition-opacity" :class="{ 'opacity-60': loading && rows }">
      <div v-if="!rows" role="status" :aria-label="`Loading ${title.toLowerCase()}`" class="grid gap-1">
        <div v-for="index in 5" :key="index" data-slot="skeleton" aria-hidden="true" class="h-8" />
      </div>
      <p v-else-if="!items.length" class="text-muted">Nothing in this period.</p>
      <ol v-else class="grid max-h-120 gap-1 overflow-y-auto">
        <li v-for="item in items" :key="item.group ?? ''" class="relative flex h-8 items-center">
          <span aria-hidden="true" class="vh-ranking-bar absolute inset-y-0 start-0 rounded-md bg-elevated" :style="{ '--vh-ranking-share': `${item.value / peak * 100}%` }" />
          <component
            :is="item.group === null ? 'div' : 'button'"
            :type="item.group === null ? undefined : 'button'"
            :title="item.group === null ? undefined : `Filter by ${item.label}`"
            class="relative flex h-full w-full min-w-0 items-center justify-between gap-3 rounded-md px-2 text-start"
            :class="{ group: item.group !== null }"
            @click="item.group !== null && emit('pick', shownField, item.group)"
          >
            <span class="min-w-0 truncate group-hover:underline group-hover:underline-offset-4" :class="item.group === null ? 'text-muted' : 'text-highlighted'">{{ item.label }}</span>
            <span class="shrink-0 tabular-nums text-highlighted">{{ consoleNumber(item.value) }}</span>
          </component>
        </li>
      </ol>
      <Button v-if="limit === shortList && items.length === shortList" class="mt-1" data-variant="ghost" data-size="xs" @click="limit = longList"><span data-slot="label">Show more</span></Button>
    </div>
  </ConsoleSection>
</template>

<style scoped>
.vh-ranking {
  font-size: 0.8125rem;
}

.vh-ranking-bar {
  width: var(--vh-ranking-share);
}
</style>
