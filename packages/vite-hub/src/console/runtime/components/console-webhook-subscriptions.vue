<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { CopyButton, Status } from "@vite-hub/ui";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { consoleDateTime } from "../client/format";
import {
  canRedeliverWebhook,
  changeSubscription,
  editableSubscriptionEvents,
  redeliverSubscription,
  createSubscription,
  deliveryLastResult,
  readSubscriptionDeliveries,
  readSubscriptions,
  subscriptionNextStep,
  subscriptionScopeLabel,
  subscriptionStatus,
  testSubscription,
  updateSubscription,
  webhookAttempts,
  webhookStateStatus,
} from "../client/webhooks";
import type { ConsoleSubscription, ConsoleSubscriptionList, ConsoleWebhookDelivery } from "../client/webhooks";
import { useConsoleToast } from "../client/toast";
import ConsoleCheckbox from "./console-checkbox.vue";
import ConsoleConfirm from "./console-confirm.vue";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleRelativeTime from "./console-relative-time.vue";
import ConsoleSection from "./console-section.vue";
import ConsoleState from "./console-state.vue";

const props = defineProps<{ readOnly: boolean }>();

const toast = useConsoleToast();
const list = ref<ConsoleSubscriptionList>();
const error = ref<unknown>();
const loading = ref(true);
let request: AbortController | undefined;

async function load(): Promise<void> {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  try {
    const next = await readSubscriptions(controller.signal);
    if (controller.signal.aborted) return;
    list.value = next;
    error.value = undefined;
  } catch (cause) {
    if (controller.signal.aborted) return;
    error.value = cause;
  } finally {
    if (request === controller) loading.value = false;
  }
}

const options = computed(() => list.value?.options);
const subscriptions = computed(() => list.value?.subscriptions ?? []);
const canAdd = computed(() => !props.readOnly && Boolean(options.value?.enabled) && subscriptions.value.length < (options.value?.limit ?? 0));

const busy = ref(new Set<string>());
async function run(key: string, label: string, action: () => Promise<unknown>): Promise<boolean> {
  if (busy.value.has(key)) return false;
  busy.value = new Set([...busy.value, key]);
  try {
    await action();
    await load();
    return true;
  } catch (cause) {
    toast.error(cause instanceof Error && cause.message ? cause.message : `Couldn't ${label}. Try again.`);
    return false;
  } finally {
    const next = new Set(busy.value);
    next.delete(key);
    busy.value = next;
  }
}

const stepLabels = { activate: "Activate", pause: "Pause", resume: "Resume", test: "Test" } as const;

async function step(subscription: ConsoleSubscription, next = subscriptionNextStep(subscription)): Promise<void> {
  if (!next) return;
  if (next === "test") {
    await run(subscription.id, "test the URL", async () => {
      const result = await testSubscription(subscription.id);
      if (result.verified) toast.show({ title: "The URL answered the challenge." });
      else toast.error(result.reason ?? "The URL did not answer the challenge.");
    });
    return;
  }
  await run(subscription.id, `${next} the subscription`, () => changeSubscription(next, subscription.id));
}

const editing = ref<ConsoleSubscription | "new">();
const form = ref({ name: "", url: "", events: new Set<string>(), kind: "", id: "", rotate: false });
const formError = ref<string>();
const withdrawn = ref<string[]>([]);
const formOpen = computed({ get: () => editing.value !== undefined, set: (open) => { if (!open) editing.value = undefined; } });
const issued = ref<string>();
const issuedOpen = computed({ get: () => issued.value !== undefined, set: (open) => { if (!open) issued.value = undefined; } });

function openForm(subscription?: ConsoleSubscription): void {
  formError.value = undefined;
  editing.value = subscription ?? "new";
  const { selected, removed } = editableSubscriptionEvents(subscription?.events ?? [], options.value?.events ?? []);
  withdrawn.value = removed;
  form.value = {
    name: subscription?.name ?? "",
    url: "",
    events: selected,
    kind: subscription?.scope.subject?.kind ?? "",
    id: subscription?.scope.subject?.id ?? "",
    rotate: false,
  };
}

function toggleEvent(event: string, on: boolean): void {
  const next = new Set(form.value.events);
  if (on) next.add(event);
  else next.delete(event);
  form.value.events = next;
}

async function save(): Promise<void> {
  const current = editing.value;
  if (!current) return;
  const { name, url, events, kind, id, rotate } = form.value;
  const scope = kind.trim() && id.trim() ? { subject: { kind: kind.trim(), id: id.trim() } } : {};
  if (!name.trim()) return void (formError.value = "Give it a name.");
  if (current === "new" && !url.trim()) return void (formError.value = "Add the HTTPS URL that gets the events.");
  if (!events.size) return void (formError.value = "Choose at least one event.");
  if (Boolean(kind.trim()) !== Boolean(id.trim())) return void (formError.value = "Give both the kind and the id of the resource, or neither.");
  const chosen = [...events];
  const ok = await run("form", "save the subscription", async () => {
    if (current === "new") {
      const created = await createSubscription({ name: name.trim(), url: url.trim(), events: chosen, scope });
      issued.value = created.secret;
      return;
    }
    const changed = await updateSubscription(current.id, { name: name.trim(), events: chosen, scope, ...(url.trim() ? { url: url.trim() } : {}), ...(rotate ? { rotateSecret: true } : {}) });
    if (changed.secret) issued.value = changed.secret;
  });
  if (ok) editing.value = undefined;
}

const removing = ref<ConsoleSubscription>();
const removeOpen = computed({ get: () => Boolean(removing.value), set: (open) => { if (!open) removing.value = undefined; } });
function confirmRemove(): void {
  const subscription = removing.value;
  removing.value = undefined;
  if (subscription) void run(subscription.id, "delete the subscription", () => changeSubscription("delete", subscription.id));
}

const history = ref<ConsoleSubscription>();
const historyRows = ref<ConsoleWebhookDelivery[]>();
const historyError = ref<unknown>();
let historyRequest: AbortController | undefined;
const historyOpen = computed({ get: () => Boolean(history.value), set: (open) => { if (!open) history.value = undefined; } });

async function loadHistory(): Promise<void> {
  historyRequest?.abort();
  const subscription = history.value;
  historyRows.value = undefined;
  historyError.value = undefined;
  if (!subscription) return;
  const controller = new AbortController();
  historyRequest = controller;
  try {
    const rows = await readSubscriptionDeliveries(subscription.id, controller.signal);
    if (!controller.signal.aborted) historyRows.value = rows;
  } catch (cause) {
    if (!controller.signal.aborted) historyError.value = cause;
  }
}

function openHistory(subscription: ConsoleSubscription): void {
  history.value = subscription;
  void loadHistory();
}

async function redeliver(entry: ConsoleWebhookDelivery): Promise<void> {
  const subscription = history.value;
  if (!subscription) return;
  await run(entry.id, "redeliver", async () => {
    await redeliverSubscription(subscription.id, entry.id);
    await loadHistory();
  });
}

const isoTime = (value: number) => new Date(value).toISOString();

onMounted(() => void load());
onBeforeUnmount(() => {
  request?.abort();
  historyRequest?.abort();
});
</script>

<template>
  <ConsoleState v-if="error" :error="error" title="Couldn't load your subscriptions" :retry="load" />
  <div v-else-if="loading" class="grid gap-3" aria-busy="true">
    <div v-for="index in 3" :key="index" data-slot="skeleton" aria-hidden="true" class="h-14 w-full" />
  </div>
  <ConsoleState
    v-else-if="options && !options.enabled"
    icon="i-vitehub-webhooks"
    title="Subscriptions are off"
    description="This app does not let users subscribe to events yet."
    fix="Call `configureUserSubscriptions({ events, trustedHosts, subject, authorize })` in a Nitro plugin to turn them on."
  />
  <ConsoleSection
    v-else
    title="Your subscriptions"
    :count="subscriptions.length"
    :description="`Signed events for the resources you may read, sent to an HTTPS URL on ${options?.hosts.join(', ') || 'a trusted host'}. Test a URL, then activate it.`"
  >
    <template v-if="canAdd" #actions>
      <Button data-variant="outline" data-size="xs" @click="openForm()"><Icon name="i-lucide-plus" data-slot="leadingIcon" /><span data-slot="label">Add subscription</span></Button>
    </template>
    <ul v-if="subscriptions.length" class="divide-y divide-default rounded-lg border border-default">
      <li v-for="subscription in subscriptions" :key="subscription.id" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
        <Status class="w-36 shrink-0" :tone="subscriptionStatus(subscription).tone" :label="subscriptionStatus(subscription).label" />
        <span class="grid min-w-0 flex-1 basis-56 gap-0.5">
          <span class="truncate text-sm font-medium text-highlighted">{{ subscription.name }}</span>
          <span class="truncate text-xs text-dimmed"><span class="font-mono text-muted">{{ subscription.host }}</span> · {{ subscription.events.join(", ") }} · {{ subscriptionScopeLabel(subscription.scope) }}</span>
        </span>
        <template v-if="!readOnly">
          <Button v-if="subscriptionNextStep(subscription)" :aria-label="`${stepLabels[subscriptionNextStep(subscription)!]} ${subscription.name}`" data-variant="outline" data-size="xs" :disabled="busy.has(subscription.id)" @click="step(subscription)">
            <Icon v-if="busy.has(subscription.id)" name="i-lucide-loader-circle" data-slot="spinner" />
            <span data-slot="label">{{ stepLabels[subscriptionNextStep(subscription)!] }}</span>
          </Button>
          <Button v-if="!subscription.disabled && subscription.state !== 'unverified'" :aria-label="`Test ${subscription.name}`" data-variant="outline" data-size="xs" :disabled="busy.has(subscription.id)" @click="step(subscription, 'test')"><span data-slot="label">Test</span></Button>
          <Button :aria-label="`Edit ${subscription.name}`" data-variant="outline" data-size="xs" :disabled="busy.has(subscription.id) || subscription.disabled" @click="openForm(subscription)"><span data-slot="label">Edit</span></Button>
        </template>
        <Button :aria-label="`History of ${subscription.name}`" data-variant="outline" data-size="xs" @click="openHistory(subscription)"><span data-slot="label">History</span></Button>
        <Button v-if="!readOnly" :aria-label="`Delete ${subscription.name}`" data-variant="outline" data-size="xs" :disabled="busy.has(subscription.id)" @click="removing = subscription"><span data-slot="label">Delete</span></Button>
      </li>
    </ul>
    <p v-else class="rounded-lg border border-dashed border-default px-3 py-4 text-center text-xs text-dimmed">You have no subscriptions.<template v-if="canAdd"> Add one to get signed events at a URL.</template></p>
  </ConsoleSection>

  <ConsoleDialog v-model:open="formOpen" :title="editing === 'new' ? 'Add a subscription' : 'Edit the subscription'" description="A new URL, or a new secret, needs a new test before it gets events.">
    <template #body>
      <form class="grid gap-4" @submit.prevent="save">
        <ConsoleField label="Name" required><ConsoleInput v-model="form.name" autocomplete="off" /></ConsoleField>
        <ConsoleField label="URL" :required="editing === 'new'" :help="editing === 'new' ? undefined : 'Leave it blank to keep the URL. A new one needs a new test.'">
          <ConsoleInput v-model="form.url" type="url" autocomplete="off" placeholder="https://" />
        </ConsoleField>
        <fieldset class="grid gap-2">
          <legend class="text-xs font-medium text-highlighted">Events</legend>
          <p v-if="withdrawn.length" class="text-xs text-warning" role="status">Saving will remove {{ withdrawn.join(", ") }} because the app no longer offers these events.</p>
          <ConsoleCheckbox v-for="event in options?.events" :key="event" :label="event" :model-value="form.events.has(event)" @update:model-value="toggleEvent(event, Boolean($event))" />
        </fieldset>
        <div class="grid grid-cols-2 gap-3">
          <ConsoleField label="Resource kind" help="Leave both blank for every resource you may read."><ConsoleInput v-model="form.kind" autocomplete="off" /></ConsoleField>
          <ConsoleField label="Resource id"><ConsoleInput v-model="form.id" autocomplete="off" /></ConsoleField>
        </div>
        <ConsoleCheckbox v-if="editing !== 'new'" v-model="form.rotate" label="Rotate the secret" description="Shows a new secret once. The subscription needs a new test." />
        <p v-if="formError" class="text-xs text-error" role="alert">{{ formError }}</p>
      </form>
    </template>
    <template #footer="{ close }">
      <Button data-variant="ghost" @click="close"><span data-slot="label">Cancel</span></Button>
      <Button data-variant="primary" :disabled="busy.has('form')" @click="save"><span data-slot="label">{{ editing === "new" ? "Add" : "Save" }}</span></Button>
    </template>
  </ConsoleDialog>

  <ConsoleDialog v-model:open="issuedOpen" title="Copy the signing secret" description="It is shown once. Your receiver uses it to check each signature and to answer the test.">
    <template #body>
      <div class="flex items-center gap-2 rounded-md bg-elevated p-3">
        <code class="min-w-0 flex-1 break-all font-mono text-xs text-highlighted">{{ issued }}</code>
        <CopyButton v-if="issued" :value="issued" aria-label="Copy the secret" size="xs" />
      </div>
    </template>
    <template #footer="{ close }">
      <Button data-variant="primary" @click="close"><span data-slot="label">I copied it</span></Button>
    </template>
  </ConsoleDialog>

  <ConsoleConfirm
    v-model:open="removeOpen"
    title="Delete this subscription?"
    :description="removing ? `${removing.name} gets no more events, and its waiting deliveries are cancelled.` : undefined"
    confirm-label="Delete"
    cancel-label="Keep"
    destructive
    @confirm="confirmRemove"
  />

  <ConsoleDialog v-model:open="historyOpen" sheet :title="history ? `History of ${history.name}` : 'History'" description="The newest 100 deliveries. Their bodies are never shown.">
    <template #body>
      <ConsoleState v-if="historyError" compact :error="historyError" title="Couldn't load the history" :retry="loadHistory" />
      <div v-else-if="!historyRows" class="grid gap-2" aria-busy="true">
        <div v-for="index in 4" :key="index" data-slot="skeleton" aria-hidden="true" class="h-10 w-full" />
      </div>
      <ul v-else-if="historyRows.length" class="divide-y divide-default rounded-lg border border-default">
        <li v-for="entry in historyRows" :key="entry.id" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
          <Status class="w-20 shrink-0" :tone="webhookStateStatus(entry.state).tone" :label="webhookStateStatus(entry.state).label" />
          <span class="grid min-w-0 flex-1 basis-40 gap-0.5">
            <span class="truncate text-sm font-medium text-highlighted">{{ entry.event }}</span>
            <span class="truncate text-xs text-dimmed">{{ webhookAttempts(entry.attempts) }} · {{ deliveryLastResult(entry, []) }} · <ConsoleRelativeTime :value="isoTime(entry.createdAt)" :title="consoleDateTime(entry.createdAt)" /></span>
          </span>
          <Button v-if="!readOnly && canRedeliverWebhook(entry.state)" :aria-label="`Redeliver ${entry.event}`" data-variant="outline" data-size="xs" :disabled="busy.has(entry.id)" @click="redeliver(entry)"><span data-slot="label">Redeliver</span></Button>
        </li>
      </ul>
      <p v-else class="rounded-lg border border-dashed border-default px-3 py-4 text-center text-xs text-dimmed">No deliveries yet. Events that match show here.</p>
    </template>
  </ConsoleDialog>
</template>
