<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { loadConsoleNavigation } from "../client/sections";
import { requestConsoleOperation } from "../client/request";
import { useConsoleToast } from "../client/toast";
import ConsoleConfirm from "./console-confirm.vue";
import ConsoleEmpty from "./console-empty.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleState from "./console-state.vue";

import type { ConsoleEventDelivery as EventDelivery } from "../../../database/console/operations";

const props = defineProps<{ sectionsBase: string }>();

const allStates = "all";
const stateItems = [
  { label: "Any state", value: allStates },
  { label: "Pending", value: "pending" },
  { label: "Sent", value: "sent" },
  { label: "Failed", value: "failed" },
];
const toast = useConsoleToast();
const deliveries = ref<EventDelivery[]>([]);
const loading = ref(true);
const error = ref<unknown>();
const actions = ref<readonly string[]>([]);
const canRetry = computed(() => actions.value.includes("events.retry"));
const canReplay = computed(() => actions.value.includes("events.replay"));
const state = ref<string>(allStates);
const listener = ref("");
const eventId = ref("");
const replaying = ref<EventDelivery>();
const replayOpen = computed({
  get: () => Boolean(replaying.value),
  set: (open: boolean) => {
    if (!open) replaying.value = undefined;
  },
});
const busy = ref(false);
let request: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function readDeliveries(value: unknown): EventDelivery[] {
  // SAFETY: `events.deliveries` answers with `{ deliveries }` of this shape.
  return value && typeof value === "object" && Array.isArray(Reflect.get(value, "deliveries")) ? Reflect.get(value, "deliveries") as EventDelivery[] : [];
}

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  try {
    deliveries.value = readDeliveries(await requestConsoleOperation("events.deliveries", {
      ...(state.value === allStates ? {} : { state: state.value }),
      ...(listener.value.trim() ? { listener: listener.value.trim() } : {}),
      ...(eventId.value.trim() ? { event: eventId.value.trim() } : {}),
    }, { signal: controller.signal }));
    error.value = undefined;
  }
  catch (cause) {
    if (controller.signal.aborted) return;
    error.value = cause;
  }
  finally {
    if (request === controller) loading.value = false;
  }
}

async function act(label: string, run: () => Promise<unknown>): Promise<void> {
  busy.value = true;
  try {
    await run();
    await load();
  }
  catch (cause) {
    toast.error(cause instanceof Error && cause.message ? cause.message : `Couldn't ${label}. Try again.`);
  }
  finally {
    busy.value = false;
  }
}

const retry = (item: EventDelivery) => act("retry the delivery", () => requestConsoleOperation("events.retry", { id: item.id }));

async function confirmReplay(): Promise<void> {
  const item = replaying.value;
  if (!item) return;
  await act("replay the delivery", () => requestConsoleOperation("events.replay", { id: item.id }));
  replaying.value = undefined;
}

function time(item: EventDelivery): string {
  return new Date(item.sentAt ?? item.nextAttemptAt).toLocaleString();
}

watch([state, listener, eventId], () => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void load(), 250);
});

onMounted(() => {
  void loadConsoleNavigation(props.sectionsBase).then((value) => { actions.value = value?.operations ?? []; });
  void load();
});
onBeforeUnmount(() => {
  request?.abort();
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <main class="flex min-h-0 flex-1 flex-col overflow-hidden" aria-label="Event deliveries">
    <div class="flex flex-wrap items-center gap-2 border-b border-default px-4 py-2">
      <ConsoleSelect v-model="state" :items="stateItems" aria-label="State" class="w-full sm:w-36" />
      <ConsoleInput v-model="listener" placeholder="Listener" aria-label="Listener" class="w-full sm:w-44" />
      <ConsoleInput v-model="eventId" placeholder="Event id" aria-label="Event id" class="w-full sm:w-56" />
    </div>
    <ConsoleState v-if="error" :error="error" title="Couldn't load the event deliveries" :retry="load" />
    <div v-else-if="loading && !deliveries.length" class="grid content-start gap-2 p-4" aria-busy="true">
      <div v-for="index in 6" :key="index" data-slot="skeleton" aria-hidden="true" class="h-9 w-full" />
    </div>
    <ConsoleEmpty
      v-else-if="!deliveries.length"
      variant="naked"
      icon="i-lucide-radio"
      title="No event deliveries"
      description="Deliveries appear here when an event reaches a listener."
      class="min-h-0 flex-1"
    />
    <div v-else class="min-h-0 flex-1 overflow-auto">
      <table class="w-full text-left text-[13px]">
        <thead class="max-sm:sr-only">
          <tr class="border-b border-default">
            <th v-for="heading in ['Event', 'Listener', 'State', 'Attempts', 'When']" :key="heading" scope="col" class="h-9 whitespace-nowrap px-3 text-xs font-medium text-dimmed">{{ heading }}</th>
            <th v-if="canRetry || canReplay" scope="col" class="h-9 whitespace-nowrap px-3 text-right text-xs font-medium text-dimmed">Action</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default max-sm:block">
          <tr v-for="item in deliveries" :key="item.id" class="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-y-1 max-sm:px-4 max-sm:py-3">
            <td class="sm:h-11 sm:px-3 sm:py-2 max-sm:break-all"><span class="font-medium text-highlighted">{{ item.name }}</span> <span class="font-mono text-xs text-muted max-sm:block">{{ item.event }}</span></td>
            <td class="max-sm:col-span-2 max-sm:break-all sm:px-3 sm:py-2">{{ item.listener }}</td>
            <td class="max-sm:col-start-2 max-sm:row-start-1 max-sm:text-right sm:px-3 sm:py-2" :class="item.state === 'failed' ? 'text-error' : ''">{{ item.state }}</td>
            <td class="tabular-nums max-sm:col-start-2 max-sm:row-start-3 max-sm:text-right max-sm:text-xs max-sm:text-muted sm:px-3 sm:py-2"><span class="sm:hidden">Attempts </span>{{ item.attempts }}</td>
            <td class="text-muted max-sm:col-start-1 max-sm:row-start-3 max-sm:text-xs sm:whitespace-nowrap sm:px-3 sm:py-2">{{ time(item) }}</td>
            <td v-if="canRetry || canReplay" class="whitespace-nowrap text-right max-sm:col-span-2 max-sm:empty:hidden sm:px-3 sm:py-2">
              <Button v-if="canRetry && item.state === 'failed'" data-variant="ghost" data-size="sm" :disabled="busy" @click="retry(item)"><span data-slot="label">Retry</span></Button>
              <Button v-if="canReplay && item.state !== 'pending'" data-variant="ghost" data-size="sm" :disabled="busy" @click="replaying = item"><span data-slot="label">Replay</span></Button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </main>

  <ConsoleConfirm
    v-model:open="replayOpen"
    title="Replay this delivery?"
    :description="replaying ? `The ${replaying.listener} listener runs ${replaying.name} again, as a new delivery. No other listener runs. Anything it already did, such as sending a message, can happen twice.` : undefined"
    confirm-label="Replay"
    destructive
    :loading="busy"
    @confirm="confirmReplay"
  />
</template>
