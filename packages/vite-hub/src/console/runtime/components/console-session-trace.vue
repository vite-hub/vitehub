<script setup lang="ts">
import * as v from "valibot";
import { useVirtualList } from "@vueuse/core";
import { consoleDuration } from "../client/format";
import { requestConsoleOperation } from "../client/request";
import ConsoleEmpty from "./console-empty.vue";
import { Button } from "@ui-sdk/vue/button";
import { CopyButton } from "@vite-hub/ui";
import { useConsoleWordWrap } from "./console-wrap";
const wordWrap = useConsoleWordWrap();
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/vue/resizable";
import { rekaLayoutStorage } from "./console-session-trace-layout";
import type { AgentInvocationView } from "./invocation";
import { computed, ref, watch } from "vue";
import {
  indexTraceLifecycles,
  isDeniedApproval,
  isLifecycleStartObservation,
  isLifecycleTerminalObservation,
  isStandaloneCancellationObservation,
  isStandaloneFailureObservation,
  isTerminalTaskObservation,
  isTerminalToolObservation,
  invocationOutcomeTimestamp,
  invocationSpanStatus,
  invocationTerminalNames,
  formatTraceTokens,
  lifecycleTerminalNames,
  slowestTraceSpan,
  standaloneSuccessfulLifecycleSequences,
  isRunRoot,
  traceDurationMs,
  traceEventId,
  traceSpanEndMs,
  traceStartBoundaryMs,
  traceTotals,
  traceTree,
} from "./console-session-trace-model";
import ConsoleStatGrid from "./console-stat-grid.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";

type Observation = AgentInvocationView["observations"][number];
type SpanStatus = "cancelled" | "completed" | "failed" | "recovered" | "running";

type TraceSpan = {
  activityId: string;
  attributes: Record<string, unknown>;
  cacheReadTokens?: number | undefined;
  depth: number;
  description?: string;
  detail?: string;
  durationMs: number;
  endMs: number;
  eventNames: string[];
  icon: string;
  id: string;
  inputTokens?: number | undefined;
  model?: string | undefined;
  name: string;
  operation: string;
  outputTokens?: number | undefined;
  parentSpanId?: string | undefined;
  sequence: number;
  spanId?: string | undefined;
  startMs: number;
  status: SpanStatus;
};

const props = defineProps<{ invocation: AgentInvocationView }>();
const emit = defineEmits<{ focusActivity: [activityId: string] }>();
const spanQuery = ref("");
const fieldQuery = ref("");
const selectedSpanId = ref<string>();

const tree = computed(() => traceTree(buildSpans(props.invocation)));
const spans = computed(() =>
  tree.value.rows.map(({ depth, span }) => {
    span.depth = depth;
    span.detail = computeSpanDetail(span);
    return span;
  }),
);
const totals = computed(() => traceTotals(spans.value));
const rootSpan = computed(() => spans.value.find((span) => span.depth === 0));
const slowestSpan = computed(() => slowestTraceSpan(spans.value));
const summaryLine = ref<string>();
const summaryResultSchema = v.object({ trace: v.object({ summary: v.object({ line: v.string() }) }) });
const traceStartMs = computed(() =>
  traceStartBoundaryMs(
    timestamp(props.invocation.startedAt || props.invocation.createdAt),
    spans.value.map((span) => span.startMs),
  ),
);
const traceEndMs = computed(() => {
  let max = timestamp(
    props.invocation.completedAt ||
      props.invocation.failedAt ||
      props.invocation.cancelledAt ||
      props.invocation.updatedAt,
  );
  for (let index = 0; index < spans.value.length; index++) {
    const span = spans.value[index]!;
    const end = traceSpanEndMs(span.startMs, span.endMs, span.durationMs);
    if (end > max) max = end;
  }
  return max;
});
const traceWindowMs = computed(() => Math.max(1, traceEndMs.value - traceStartMs.value));
const spanSearchCache = new WeakMap<TraceSpan, string>();
const filteredSpans = computed(() => {
  const query = spanQuery.value.trim().toLowerCase();
  if (!query) return spans.value;
  return spans.value.filter((span) => spanSearchText(span).includes(query));
});
const {
  list: visibleSpans,
  containerProps: traceContainerProps,
  wrapperProps: traceWrapperProps,
} = useVirtualList(filteredSpans, { itemHeight: 44, overscan: 12 });
const renderedSpans = computed(() =>
  visibleSpans.value.length > 0
    ? visibleSpans.value
    : filteredSpans.value.slice(0, 24).map((data, index) => ({ data, index })),
);
const selectedSpan = computed(
  () => spans.value.find((span) => span.id === selectedSpanId.value) ?? spans.value[0],
);
const traceLayoutStorage = rekaLayoutStorage("vitehub-session-trace-layout", ["waterfall", "detail"]);
const selectedAttributes = computed(() =>
  selectedSpan.value
    ? {
        ...selectedSpan.value.attributes,
        "span.id": selectedSpan.value.id,
        "trace.id": props.invocation.traceId,
        "span.operation": selectedSpan.value.operation,
        "span.status": selectedSpan.value.status,
        "span.start_time": new Date(selectedSpan.value.startMs).toISOString(),
        "span.end_time": new Date(
          traceSpanEndMs(
            selectedSpan.value.startMs,
            selectedSpan.value.endMs,
            selectedSpan.value.durationMs,
          ),
        ).toISOString(),
        "span.duration_ms": selectedSpan.value.durationMs,
        "span.events": selectedSpan.value.eventNames,
      }
    : {},
);
const filteredAttributes = computed(() => {
  const query = fieldQuery.value.trim().toLowerCase();
  return Object.entries(selectedAttributes.value).filter(
    ([key, value]) => !query || `${key} ${searchable(value)}`.toLowerCase().includes(query),
  );
});
const ticks = computed(() =>
  [0, 0.25, 0.5, 0.75, 1].map((position) => ({
    label: formatAxis(traceWindowMs.value * position),
    position,
  })),
);

watch(
  spans,
  (value) => {
    if (!value.some((span) => span.id === selectedSpanId.value))
      selectedSpanId.value = value[0]?.id;
  },
  { immediate: true },
);

watch(
  () => [props.invocation.id, props.invocation.updatedAt],
  async () => {
    const id = props.invocation.id;
    try {
      const result = v.safeParse(summaryResultSchema, await requestConsoleOperation("traces.get", { id }));
      if (id === props.invocation.id) summaryLine.value = result.success ? result.output.trace.summary.line : undefined;
    } catch (error) {
      summaryLine.value = undefined;
      console.error("[vitehub] The run summary failed to load.", error);
    }
  },
  { immediate: true },
);

watch(selectedSpanId, () => {
  fieldQuery.value = "";
});

function buildSpans(invocation: AgentInvocationView): TraceSpan[] {
  const observations = [...invocation.observations].sort(
    (left, right) => left.sequence - right.sequence,
  );
  const starts = traceStarts(observations);
  const lifecycles = indexTraceLifecycles(starts, observations, (start) =>
    terminalNames(start, invocation),
  );
  const result = lifecycles.map(({ start, finish, observations: events }) =>
    pairedSpan(start, finish, events, invocation),
  );
  const representedSequences = new Set(
    lifecycles.flatMap(({ finish }) => (finish ? [finish.sequence] : [])),
  );
  const standaloneSuccessfulTerminals = standaloneSuccessfulLifecycleSequences(
    observations,
    representedSequences,
  );

  for (const observation of observations) {
    const failed = isStandaloneFailureObservation(observation.name);
    const cancelled = isStandaloneCancellationObservation(observation.name);
    const successfulTerminal = standaloneSuccessfulTerminals.has(observation.sequence);
    const successfulTool = successfulTerminal && isTerminalToolObservation(observation.name);
    const cancelledTool = isTerminalToolObservation(observation.name) && cancelled;
    const terminalTool =
      isTerminalToolObservation(observation.name) &&
      (failed || cancelledTool) &&
      isLifecycleTerminalObservation(observation.name);
    if (!failed && !successfulTerminal && !cancelled) continue;
    const id = eventId(observation);
    if (representedSequences.has(observation.sequence)) continue;
    const at = timestamp(observation.timestamp);
    const recovered =
      observation.attributes?.["error.recoverable"] === true && invocation.status === "completed";
    const operation =
      successfulTool || terminalTool
        ? "execute_tool"
        : isTerminalTaskObservation(observation.name)
          ? "run_task"
          : successfulTerminal || cancelled
            ? operationName(observation, observation.attributes ?? {})
            : "error";
    const deniedApproval = isDeniedApproval(operation, observation.attributes ?? {});
    const target = operationTarget(operation, observation.attributes ?? {}, invocation);
    const durationMs =
      successfulTool || terminalTool
        ? Math.max(0, traceDurationMs(operation, observation.attributes ?? {}, 0))
        : 0;
    result.push({
      activityId: activityId(observation),
      attributes: { ...observation.attributes },
      depth: 1,
      durationMs,
      endMs: at,
      eventNames: [observation.name],
      icon: successfulTerminal
        ? spanIcon(operation)
        : cancelled
          ? "i-lucide-ban"
          : recovered
            ? "i-lucide-circle-check"
            : "i-lucide-circle-alert",
      id: `${id}:${successfulTerminal ? "terminal" : "error"}:${observation.sequence}`,
      name: target
        ? `${operation} ${target}`
        : recovered && observation.name === "agent.stream.error"
          ? "Stream recovered"
          : humanize(observation.name),
      operation: recovered ? "recovery" : operation,
      parentSpanId: stringValue(observation.attributes?.["otlp.span.parent_id"]),
      spanId: stringValue(observation.attributes?.["otlp.span.id"]),
      sequence: observation.sequence,
      startMs: at - durationMs,
      status: deniedApproval
        ? "failed"
        : successfulTerminal
          ? "completed"
          : cancelled
            ? "cancelled"
            : recovered
              ? "recovered"
              : "failed",
    });
  }

  if (!result.some(isRunRoot))
    result.unshift(invocationSpan(invocation, observations));
  return result;
}

function traceStarts(observations: Observation[]): Observation[] {
  const starts: Observation[] = [];
  const openTools = new Map<string, number>();
  for (const observation of observations) {
    const id = eventId(observation);
    if (
      observation.name.startsWith("agent.tool.") &&
      isLifecycleStartObservation(observation.name)
    ) {
      const openIndex = openTools.get(id);
      if (openIndex === undefined) {
        openTools.set(id, starts.push(observation) - 1);
      } else {
        const start = starts[openIndex]!;
        starts[openIndex] = {
          ...start,
          attributes: { ...start.attributes, ...observation.attributes },
        };
      }
      continue;
    }
    if (
      isTerminalToolObservation(observation.name) &&
      isLifecycleTerminalObservation(observation.name)
    )
      openTools.delete(id);
    if (
      isLifecycleStartObservation(observation.name) ||
      observation.name === "agent.approval.request"
    )
      starts.push(observation);
  }
  return starts;
}

function pairedSpan(
  start: Observation,
  finish: Observation | undefined,
  events: Observation[],
  invocation: AgentInvocationView,
): TraceSpan {
  const id = eventId(start);
  const attributes = Object.assign({}, ...events.map((event) => event.attributes ?? {}));
  const operation = operationName(start, attributes);
  const parentSpanId = stringValue(attributes["otlp.span.parent_id"]);
  const root = isRunRoot({ operation, parentSpanId });
  const otlpRoot = root && invocation.origin === "otlp";
  const startMs = timestamp(otlpRoot ? invocation.startedAt || invocation.createdAt : start.timestamp);
  const persistedEnd = root ? invocationOutcomeTimestamp(invocation.status, invocation) : undefined;
  const observedEndMs = timestamp(persistedEnd || finish?.timestamp || invocation.updatedAt);
  const target = operationTarget(operation, attributes, invocation);
  const status = root ? invocationSpanStatus(invocation.status) : spanStatus(finish, attributes, operation);
  const durationMs = Math.max(0, otlpRoot ? observedEndMs - startMs : traceDurationMs(operation, attributes, observedEndMs - startMs));
  const endMs = traceSpanEndMs(startMs, observedEndMs, durationMs);
  return {
    activityId: activityId(start),
    attributes,
    cacheReadTokens: numeric(attributes["gen_ai.usage.cache_read.input_tokens"]),
    depth: root ? 0 : 1,
    description: spanDescription(attributes),
    durationMs,
    endMs,
    eventNames: events.map((event) => event.name),
    icon: spanIcon(operation),
    id: `${id}:${start.sequence}`,
    inputTokens: numeric(attributes["gen_ai.usage.input_tokens"]),
    model: operation === "chat" ? target : undefined,
    name: target ? `${operation} ${target}` : operation,
    operation,
    outputTokens: numeric(attributes["gen_ai.usage.output_tokens"]),
    parentSpanId,
    sequence: start.sequence,
    spanId: stringValue(attributes["otlp.span.id"]),
    startMs,
    status,
  };
}

function terminalNames(start: Observation, invocation: AgentInvocationView): string[] {
  if (start.name.startsWith("agent.invocation.") && isLifecycleStartObservation(start.name))
    return invocationTerminalNames(invocation.status);
  if (start.name === "agent.task.started")
    return ["agent.task.completed", "agent.task.failed", "agent.task.cancelled"];
  if (start.name === "agent.approval.request") return ["agent.approval.decision"];
  return lifecycleTerminalNames(start.name);
}

function invocationSpan(invocation: AgentInvocationView, observations: Observation[]): TraceSpan {
  const start = observations.find((observation) => observation.name === "agent.invocation.start");
  const finish = observations.find((observation) => observation.name === "agent.invocation.finish");
  const startMs = timestamp((invocation.origin !== "otlp" && start?.timestamp) || invocation.startedAt || invocation.createdAt);
  const endMs = timestamp(
    invocationOutcomeTimestamp(invocation.status, invocation) ||
      finish?.timestamp ||
      invocation.updatedAt,
  );
  return {
    activityId: start ? activityId(start) : invocation.id,
    attributes: { ...start?.attributes, ...finish?.attributes },
    depth: 0,
    durationMs: Math.max(
      0,
      invocation.origin === "otlp" ? endMs - startMs : numeric(finish?.attributes?.["invocation.durationMs"]) ?? endMs - startMs,
    ),
    endMs,
    eventNames: [start?.name, finish?.name].filter((value): value is string => Boolean(value)),
    icon: "i-lucide-bot",
    id: stringAttribute(start, "agent.invocation.id") || invocation.id,
    name: `invoke_agent ${invocation.agentName || "agent"}`,
    operation: "invoke_agent",
    sequence: start?.sequence ?? 0,
    startMs,
    status: invocationSpanStatus(invocation.status),
  };
}

function eventId(observation: Observation) {
  return traceEventId(observation);
}

function activityId(observation: Observation) {
  const attributes = observation.attributes ?? {};
  const messageId = attributes["message.id"];
  return String(
    attributes["step.id"] ??
      attributes["tool.id"] ??
      attributes["approval.id"] ??
      attributes["model.call.id"] ??
      (messageId
        ? `${String(messageId)}:${String(attributes["message.phase"] ?? "message")}`
        : `observation:${observation.sequence}`),
  );
}

function operationName(observation: Observation, attributes: Record<string, unknown>) {
  const explicit = attributes["gen_ai.operation.name"];
  if (typeof explicit === "string" && explicit) return explicit;
  if (observation.name.startsWith("agent.invocation.")) return "invoke_agent";
  if (observation.name.startsWith("agent.tool.")) return "execute_tool";
  if (observation.name.startsWith("agent.approval.")) return "tool_approval";
  if (observation.name.startsWith("agent.task.")) return "run_task";
  return observation.name.replace(/\.(start|started|finish|completed)$/, "");
}

function operationTarget(
  operation: string,
  attributes: Record<string, unknown>,
  invocation: AgentInvocationView,
) {
  if (operation === "invoke_agent") {
    return stringValue(attributes["otlp.span.parent_id"])
      ? stringValue(attributes["gen_ai.agent.name"]) || "agent"
      : invocation.agentName || "agent";
  }
  const keys =
    operation === "execute_tool"
      ? ["gen_ai.tool.name", "tool.name"]
      : operation === "tool_approval"
        ? ["approval.name"]
        : ["gen_ai.request.model", "model.id", "agent.name"];
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === "string" && value) return value;
  }
}

function spanStatus(
  finish: Observation | undefined,
  attributes: Record<string, unknown>,
  operation: string,
): SpanStatus {
  if (isDeniedApproval(operation, attributes)) return "failed";
  if (finish?.name.endsWith(".error")) return "failed";
  if (finish?.name.endsWith(".failed")) return "failed";
  if (
    finish?.name.endsWith(".abort") ||
    finish?.name.endsWith(".cancel") ||
    finish?.name.endsWith(".cancelled")
  )
    return "cancelled";
  if (!finish) return "running";
  const rawOutput = record(attributes["tool.output"]);
  const output = record(rawOutput?.item) ?? rawOutput;
  const exitCode = numeric(output?.exitCode);
  return (exitCode !== undefined && exitCode !== 0) ||
    typeof attributes["error.message"] === "string"
    ? "failed"
    : "completed";
}

function spanDescription(attributes: Record<string, unknown>) {
  const rawInput = record(attributes["tool.input"]);
  const input = record(rawInput?.item) ?? rawInput;
  const command = input?.command;
  if (typeof command === "string") return compact(command, 90);
  const path = attributes["tool.path"];
  return typeof path === "string" ? path : undefined;
}

function spanIcon(operation: string) {
  if (operation === "invoke_agent") return "i-lucide-bot";
  if (operation === "chat") return "i-lucide-message-square-more";
  if (operation === "execute_tool") return "i-lucide-wrench";
  if (operation === "tool_approval") return "i-lucide-shield-check";
  return "i-lucide-layers-3";
}

function computeSpanDetail(span: TraceSpan) {
  if (span.operation === "chat") return tokenDetail(span);
  if (span.operation !== "invoke_agent" || !span.parentSpanId) return span.description;
  const own = traceTotals(tree.value.subtree(span));
  const nested = own.subagents - 1;
  return [
    `${own.llmCalls} LLM`,
    `${own.toolCalls} tools`,
    `${formatTraceTokens(own.inputTokens + own.outputTokens)} tokens`,
    ...(nested > 0 ? [`incl. ${nested} ${nested === 1 ? "subagent" : "subagents"}`] : []),
  ].join(" · ");
}

function tokenDetail(span: TraceSpan) {
  if (span.inputTokens === undefined && span.outputTokens === undefined) return undefined;
  return [
    `${formatTraceTokens(span.inputTokens ?? 0)} in`,
    `${formatTraceTokens(span.outputTokens ?? 0)} out`,
    ...(span.cacheReadTokens ? [`${formatTraceTokens(span.cacheReadTokens)} cached`] : []),
  ].join(" · ");
}

function barStyle(span: TraceSpan) {
  const left = Math.max(
    0,
    Math.min(100, ((span.startMs - traceStartMs.value) / traceWindowMs.value) * 100),
  );
  const width = Math.max(0, Math.min(100 - left, (span.durationMs / traceWindowMs.value) * 100));
  return { left: `${left}%`, width: `max(3px, ${width}%)` };
}

function spanSearchText(span: TraceSpan) {
  let cached = spanSearchCache.get(span);
  if (cached === undefined) {
    cached = `${span.name} ${span.description || ""} ${span.eventNames.join(" ")} ${searchable(span.attributes)}`.toLowerCase();
    spanSearchCache.set(span, cached);
  }
  return cached;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}

function stringAttribute(observation: Observation | undefined, key: string) {
  const value = observation?.attributes?.[key];
  return typeof value === "string" ? value : undefined;
}

function numeric(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function timestamp(value: Date | string | undefined) {
  const result = value instanceof Date ? value.valueOf() : Date.parse(value || "");
  return Number.isFinite(result) ? result : Date.now();
}

const stripFacts = computed(() => [
  { label: "Duration", value: formatDuration(rootSpan.value?.durationMs ?? 0) },
  {
    label: "Tokens in / out",
    value: `${formatTraceTokens(totals.value.inputTokens)} / ${formatTraceTokens(totals.value.outputTokens)}`,
  },
  { label: "Cache read", value: formatTraceTokens(totals.value.cacheReadTokens) },
  { label: "Models", value: totals.value.models.join(", ") || "none" },
  { label: "LLM calls", value: totals.value.llmCalls },
  { label: "Tool calls", value: totals.value.toolCalls },
  { label: "Errors", value: totals.value.errors },
]);

const summaryFacts = computed(() => selectedSpan.value ? [
  { label: "Duration", value: formatDuration(selectedSpan.value.durationMs) },
  { label: "Trace ID", value: shortId(props.invocation.traceId) },
  { label: "Span ID", value: shortId(selectedSpan.value.id) },
] : []);

function formatDuration(durationMs: number) {
  return consoleDuration(durationMs) ?? "";
}

function formatAxis(durationMs: number) {
  return durationMs < 1 ? "0ms" : formatDuration(durationMs);
}

function shortId(value: string) {
  return value.replace(/^sha256_/, "").slice(0, 16);
}

function humanize(value: string) {
  return value.replaceAll(".", " ").replaceAll("_", " ");
}

function compact(value: string, limit: number) {
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine.length <= limit ? oneLine : `${oneLine.slice(0, limit - 1)}…`;
}

function searchable(value: unknown) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function displayValue(value: unknown) {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const selectedAttributesText = () => JSON.stringify(selectedAttributes.value, null, 2);
</script>

<template>
  <Resizable
    id="session-trace-layout"
    auto-save-id="vitehub-session-trace-layout"
    :storage="traceLayoutStorage"
    orientation="vertical"
    class="session-trace"
  >
    <ResizablePanel
      id="waterfall"
      :default-size="selectedSpan ? 65 : 100"
      :min-size="25"
      class="session-trace__panel"
    >
      <div class="session-trace__waterfall">
        <section class="session-trace__strip" aria-label="Run summary">
          <p v-if="summaryLine">{{ summaryLine }}</p>
          <ConsoleStatGrid :items="stripFacts" :columns="4" label="Run totals" />
          <small v-if="totals.subagents > 0">Totals include {{ totals.subagents }} {{ totals.subagents === 1 ? "subagent" : "subagents" }}.</small>
        </section>
        <div class="session-trace__search">
          <ConsoleInput
            v-model="spanQuery"
            icon="i-lucide-search"
            placeholder="Search spans"
            class="w-full"
          />
          <span>{{ filteredSpans.length }} spans</span>
        </div>

        <div v-bind="traceContainerProps" class="session-trace__table-scroll">
          <div class="session-trace__table">
            <div class="session-trace__table-head">
              <strong>Name</strong>
              <div class="session-trace__axis">
                <span
                  v-for="tick in ticks"
                  :key="tick.position"
                  :style="{ left: `${tick.position * 100}%` }"
                  >{{ tick.label }}</span
                >
              </div>
            </div>
            <div v-if="filteredSpans.length > 0" v-bind="traceWrapperProps" class="session-trace__rows">
              <button
                v-for="{ data: span } in renderedSpans"
                :key="span.id"
                type="button"
                class="session-trace__row"
                :data-selected="selectedSpan?.id === span.id"
                :data-status="span.status"
                @click="
                  selectedSpanId = span.id;
                  emit('focusActivity', span.activityId);
                "
              >
                <span
                  class="session-trace__name"
                  :style="{ paddingInlineStart: `${0.75 + span.depth * 1.1}rem` }"
                >
                  <Icon :name="span.icon" />
                  <span
                    ><span class="session-trace__title"
                      ><strong>{{ span.name }}</strong
                      ><em v-if="slowestSpan === span">Slowest</em></span
                    ><small v-if="span.detail">{{ span.detail }}</small></span
                  >
                </span>
                <span class="session-trace__timeline">
                  <i
                    v-for="tick in ticks"
                    :key="tick.position"
                    :style="{ left: `${tick.position * 100}%` }"
                  />
                  <span
                    class="session-trace__bar"
                    :data-wide="span.durationMs / traceWindowMs > 0.16"
                    :style="barStyle(span)"
                    ><span>{{ formatDuration(span.durationMs) }}</span></span
                  >
                </span>
              </button>
            </div>
            <div v-else class="session-trace__rows">
              <ConsoleEmpty variant="naked" icon="i-lucide-search" title="No spans match this search" />
            </div>
          </div>
        </div>
      </div>
    </ResizablePanel>

    <template v-if="selectedSpan">
      <ResizableHandle
        id="session-trace-layout-handle-0"
        aria-label="Resize span details"
        class="group relative h-1 shrink-0 cursor-row-resize data-[disabled]:cursor-default"
      >
        <span
          class="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-(--border) transition-colors group-hover:bg-(--ui-border-accented) group-data-[hovering]:bg-(--ui-border-accented) group-data-[dragging]:bg-(--ui-border-accented)"
        />
      </ResizableHandle>

      <ResizablePanel id="detail" :default-size="35" :min-size="20" class="session-trace__panel">
        <aside class="session-trace__detail" :data-wrap="wordWrap">
          <header class="session-trace__detail-head">
            <strong
              ><i :data-status="selectedSpan.status" />Span {{ shortId(selectedSpan.id) }}</strong
            >
            <Button aria-label="Wrap lines" :aria-pressed="wordWrap" data-variant="ghost" data-size="xs" @click="wordWrap = !wordWrap"><Icon name="i-lucide-wrap-text" data-slot="leadingIcon" /><span data-slot="label">Wrap</span></Button>
            <CopyButton :key="selectedSpan.id" :value="selectedAttributesText" label="Copy attributes" size="xs" />
          </header>
          <section class="session-trace__summary">
            <span>{{ selectedSpan.operation.replaceAll("_", " ") }} · {{ selectedSpan.status }}</span>
            <h3><Icon :name="selectedSpan.icon" />{{ selectedSpan.name }}</h3>
            <ConsoleStatGrid :items="summaryFacts" :columns="3" label="Span summary">
              <template #value="{ item }"><span :class="item.label === 'Duration' ? '' : 'font-mono text-xs'">{{ item.value }}</span></template>
            </ConsoleStatGrid>
          </section>
          <div class="session-trace__field-search">
            <ConsoleInput
              v-model="fieldQuery"
              icon="i-lucide-search"
              placeholder="Search fields…"
            />
          </div>
          <div class="session-trace__fields">
            <section v-for="[key, value] in filteredAttributes" :key="key">
              <span>{{ key }}</span>
              <pre>{{ displayValue(value) }}</pre>
            </section>
            <ConsoleEmpty v-if="filteredAttributes.length === 0" variant="naked" icon="i-lucide-search" title="No fields match this search" />
          </div>
        </aside>
      </ResizablePanel>
    </template>
  </Resizable>
</template>
