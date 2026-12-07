<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref, watch } from "vue";

import { cancelConsoleWorkflow, controlConsoleWorkflow, isConsoleWorkflowRunActive, parseConsoleWorkflowPayload, readConsoleWorkflow, sendConsoleWorkflowEvent, startConsoleWorkflow } from "../client/workflow";
import type { ConsoleWorkflowRunView } from "../client/workflow";
import { consoleStatusValue } from "../client/format";
import { useConsoleToast } from "../client/toast";
import { CopyButton, Status } from "@vite-hub/ui";
import ConsoleConfirm from "./console-confirm.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSection from "./console-section.vue";
import ConsoleTextarea from "./console-textarea.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const props = defineProps<{
  base: string;
  operations: readonly string[];
  workflow: string;
}>();

const toast = useConsoleToast();
const payloadText = ref("");
const starting = ref(false);
const startError = ref<string>();
const runs = ref<ConsoleWorkflowRunView[]>([]);
const busyRun = ref<string>();
const cancelTarget = ref<ConsoleWorkflowRunView>();
const eventRunId = ref("");
const eventType = ref("");
const eventPayload = ref("");
const sending = ref(false);
const eventError = ref<string>();

const canStart = computed(() => props.operations.includes("workflow.start"));
const canSendEvent = computed(() => props.operations.includes("workflow.send-event"));
const canResume = computed(() => props.operations.includes("workflow.resume"));
const canRestart = computed(() => props.operations.includes("workflow.restart"));
const workflowRuns = computed(() => runs.value.filter((run) => run.workflow === props.workflow));

watch(() => props.workflow, () => {
  startError.value = undefined;
});

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function statusOf(run: ConsoleWorkflowRunView): { label: string; pending?: boolean; tone: "error" | "neutral" | "success" | "warning" } {
  const status = consoleStatusValue(run.status);
  return { label: status?.label ?? run.status, tone: status?.tone ?? "neutral", ...(status?.pending ? { pending: true } : {}) };
}

function replaceRun(next: ConsoleWorkflowRunView): void {
  runs.value = [next, ...runs.value.filter((run) => !(run.id === next.id && run.workflow === next.workflow))];
}

async function start(): Promise<void> {
  if (starting.value) return;
  starting.value = true;
  startError.value = undefined;
  try {
    const run = await startConsoleWorkflow(props.base, props.workflow, parseConsoleWorkflowPayload(payloadText.value));
    replaceRun(run);
    toast.show({ title: "Run started" });
  } catch (error) {
    startError.value = message(error, "The Console could not start this Workflow.");
  } finally {
    starting.value = false;
  }
}

async function refresh(run: ConsoleWorkflowRunView): Promise<void> {
  if (busyRun.value) return;
  busyRun.value = run.id;
  try {
    replaceRun(await readConsoleWorkflow(props.base, run));
  } catch (error) {
    toast.error(message(error, "The Console could not read this run."));
  } finally {
    busyRun.value = undefined;
  }
}

async function confirmCancel(): Promise<void> {
  const run = cancelTarget.value;
  if (!run || busyRun.value) return;
  busyRun.value = run.id;
  try {
    replaceRun(await cancelConsoleWorkflow(props.base, run));
    toast.show({ title: "Run cancelled" });
  } catch (error) {
    toast.error(message(error, "The Console could not cancel this run."));
  } finally {
    cancelTarget.value = undefined;
    busyRun.value = undefined;
  }
}

async function control(run: ConsoleWorkflowRunView, action: "pause" | "restart" | "resume"): Promise<void> {
  if (busyRun.value) return;
  busyRun.value = run.id;
  try {
    replaceRun(await controlConsoleWorkflow(props.base, action, run));
    toast.show({ title: `Run ${action === "pause" ? "paused" : action === "resume" ? "resumed" : "restarted"}` });
  } catch (error) {
    toast.error(message(error, `The Console could not ${action} this run.`));
  } finally {
    busyRun.value = undefined;
  }
}

async function sendEvent(): Promise<void> {
  if (sending.value || !eventRunId.value.trim() || !eventType.value.trim()) return;
  sending.value = true;
  eventError.value = undefined;
  try {
    await sendConsoleWorkflowEvent(props.base, { id: eventRunId.value.trim(), workflow: props.workflow }, eventType.value.trim(), parseConsoleWorkflowPayload(eventPayload.value));
    toast.show({ title: "Event sent" });
    eventType.value = "";
    eventPayload.value = "";
  } catch (error) {
    eventError.value = message(error, "The Console could not send this event.");
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <div v-if="canStart || canSendEvent || workflowRuns.length" class="grid gap-6">
    <ConsoleSection v-if="canStart" :level="3" title="Start a run">
      <ConsoleTextarea v-model="payloadText" :rows="5" textarea-class="font-mono" aria-label="Payload (JSON)" placeholder="Payload as JSON. Leave empty to start without one." />
      <p v-if="startError" class="text-xs text-error" role="alert">{{ startError }}</p>
      <div class="flex justify-end">
        <Button data-variant="solid" data-size="sm" :disabled="starting" :aria-busy="starting || undefined" @click="start"><Icon v-if="starting" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-play" data-slot="leadingIcon" /><span data-slot="label">Start</span></Button>
      </div>
    </ConsoleSection>

    <ConsoleSection v-if="workflowRuns.length" :level="3" title="Runs started here">
      <ul class="divide-y divide-default">
        <li v-for="run in workflowRuns" :key="run.id" class="grid gap-2 py-2.5">
          <div class="flex min-w-0 items-center gap-2">
            <span class="min-w-0 truncate font-mono text-xs text-highlighted" :title="run.id">{{ run.id }}</span>
            <ConsoleTooltip text="Copy run ID">
              <CopyButton class="-ms-1 me-auto" :value="run.id" aria-label="Copy run ID" size="xs" />
            </ConsoleTooltip>
            <Status :label="statusOf(run).label" :tone="statusOf(run).tone" :pulse="statusOf(run).pending" />
            <ConsoleTooltip text="Refresh">
              <Button aria-label="Refresh run" data-variant="ghost" data-size="xs" data-square :disabled="busyRun === run.id" :aria-busy="(busyRun === run.id) || undefined" @click="refresh(run)"><Icon v-if="busyRun === run.id" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleTooltip v-if="run.status === 'paused' && canResume" text="Resume run">
              <Button aria-label="Resume run" data-variant="ghost" data-size="xs" data-square :disabled="Boolean(busyRun)" @click="control(run, 'resume')"><Icon name="i-lucide-play" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleTooltip v-else-if="isConsoleWorkflowRunActive(run.status)" text="Pause run">
              <Button aria-label="Pause run" data-variant="ghost" data-size="xs" data-square :disabled="Boolean(busyRun)" @click="control(run, 'pause')"><Icon name="i-lucide-pause" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleTooltip v-if="canRestart" text="Restart run">
              <Button aria-label="Restart run" data-variant="ghost" data-size="xs" data-square :disabled="Boolean(busyRun)" @click="control(run, 'restart')"><Icon name="i-lucide-rotate-ccw" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
            <ConsoleTooltip v-if="isConsoleWorkflowRunActive(run.status)" text="Cancel run">
              <Button aria-label="Cancel run" data-variant="ghost" data-color="error" data-size="xs" data-square :disabled="Boolean(busyRun)" @click="cancelTarget = run"><Icon name="i-lucide-square" data-slot="leadingIcon" /></Button>
            </ConsoleTooltip>
          </div>
          <p v-if="run.error" class="text-xs text-error">{{ run.error }}</p>
          <div v-if="run.result" class="relative">
            <pre class="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-elevated p-3 pe-10 font-mono text-xs leading-5 text-toned"><code>{{ run.result }}</code></pre>
            <ConsoleTooltip text="Copy result">
              <CopyButton class="absolute end-1.5 top-1.5" :value="run.result" aria-label="Copy result" size="xs" />
            </ConsoleTooltip>
          </div>
        </li>
      </ul>
    </ConsoleSection>

    <ConsoleSection v-if="canSendEvent" :level="3" title="Send an event">
      <ConsoleInput v-model="eventRunId" aria-label="Run ID" placeholder="Run ID" input-class="font-mono" />
      <ConsoleInput v-model="eventType" aria-label="Event type" placeholder="Event type, such as approved" input-class="font-mono" />
      <ConsoleTextarea v-model="eventPayload" :rows="3" textarea-class="font-mono" aria-label="Event payload (JSON)" placeholder="Payload as JSON. Optional." />
      <p v-if="eventError" class="text-xs text-error" role="alert">{{ eventError }}</p>
      <div class="flex justify-end">
        <Button data-variant="outline" data-size="sm" :disabled="(!eventRunId.trim()) || (!eventType.trim()) || sending" :aria-busy="sending || undefined" @click="sendEvent"><Icon v-if="sending" name="i-lucide-loader-circle" data-slot="spinner" /><Icon v-else name="i-lucide-corner-down-right" data-slot="leadingIcon" /><span data-slot="label">Send</span></Button>
      </div>
    </ConsoleSection>

    <ConsoleConfirm
      :open="Boolean(cancelTarget)"
      title="Cancel this run?"
      cancel-label="Keep running"
      confirm-label="Cancel run"
      destructive
      :loading="Boolean(busyRun)"
      @update:open="(open: boolean) => { if (!open) cancelTarget = undefined }"
      @confirm="confirmCancel"
    >
      <p>
        <span class="font-mono text-xs text-highlighted">{{ cancelTarget?.id }}</span> stops. A run that already ended keeps its status.
      </p>
    </ConsoleConfirm>
  </div>
</template>
