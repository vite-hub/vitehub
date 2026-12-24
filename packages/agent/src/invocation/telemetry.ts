/**
 * The Invocation trace log and its export to telemetry Capabilities, as OpenTelemetry spans, logs and configuration.
 * Live exports go in batches. A Capability that does not allow content gets no inputs, instructions or outputs.
 * An export failure is logged and does not fail the Invocation.
 */
import { driverMessageKeys, driverMessages, selectedHistoryMessage } from "./telemetry-messages.ts"
import { agentInvocationName } from "../internal/agent-invocation-name.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import {
  type TraceEventLogEntry,
  createTraceEventLog,
  type OpenTelemetrySpanView,
  type OpenTelemetryLogRecordView,
  deriveTraceRuns,
  normalizeRuntimeDiagnosticError,
} from "@vite-hub/runtime"
import { isTraceContentAttributeKey, traceEventsToOpenTelemetryLogRecords, traceEventsToOpenTelemetrySpans } from "@vite-hub/runtime/internal/trace"
import { getAgentTelemetryConfiguration } from "../internal/agent-telemetry.ts"
import { type AgentCapabilityRegistries, normalizeCapabilities } from "../capability-runtime.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { agentInvocationJournalTraceLogSymbol, agentInvocationJournalContentTraceLogSymbol } from "../trace.ts"
import type {
  ResolvedAgentRuntimeContext,
  AgentCapabilityDefinition,
  AgentTelemetryContentOptions,
  AgentInspectionValue,
  AgentTelemetryConfiguration,
  AgentInvocationContextStore,
  AgentRuntimeConfig,
} from "../types.ts"

export function registerAgentBackgroundTask(runtime: Pick<ResolvedAgentRuntimeContext, "waitUntil">, task: Promise<unknown>): void {
  void task.catch(() => {})
  try {
    runtime.waitUntil(task)
  }
  catch {
    console.warn("[vitehub] Could not register an Agent background task with waitUntil.")
  }
}

export function agentInvocationTraceLog(
  traceLog: NonNullable<ResolvedAgentRuntimeContext["traceLog"]>,
  invocationId: string,
  runId?: string,
  trace?: NonNullable<ResolvedAgentRuntimeContext["trace"]>,
  onAppend?: (entry: TraceEventLogEntry) => void,
): NonNullable<ResolvedAgentRuntimeContext["traceLog"]> {
  const invocationTraceLog = {
    async append(event: Parameters<typeof traceLog.append>[0]) {
      const entry = await traceLog.append(agentInvocationTraceEvent(event, invocationId, runId, trace))
      onAppend?.(entry)
      return entry
    },
    entries: () => traceLog.entries(),
  }
  if (agentInvocationJournalTraceLogSymbol in traceLog) {
    Object.defineProperty(invocationTraceLog, agentInvocationJournalTraceLogSymbol, { value: true })
  }
  if (agentInvocationJournalContentTraceLogSymbol in traceLog) {
    Object.defineProperty(invocationTraceLog, agentInvocationJournalContentTraceLogSymbol, { value: true })
  }
  if (agentTelemetryPendingEntriesSymbol in traceLog) {
    Object.defineProperty(invocationTraceLog, agentTelemetryPendingEntriesSymbol, {
      // SAFETY: The symbol presence check establishes the private pending-entry journal contract.
      value: (traceLog as typeof traceLog & {
        [agentTelemetryPendingEntriesSymbol]: {
          compact: () => void
          entries: () => TraceEventLogEntry[]
          release: (sequence: number) => void
        }
      })[agentTelemetryPendingEntriesSymbol],
    })
  }
  return invocationTraceLog
}

function agentInvocationTraceEvent(
  event: Parameters<NonNullable<ResolvedAgentRuntimeContext["traceLog"]>["append"]>[0],
  invocationId: string,
  runId?: string,
  trace?: NonNullable<ResolvedAgentRuntimeContext["trace"]>,
) {
  return {
    ...event,
    trace: event.trace || trace,
    attributes: {
      ...event.attributes,
      "agent.invocation.id": invocationId,
      ...(runId ? { "agent.run.id": runId } : {}),
    },
  }
}

export function agentContentTraceLog(
  destination: ResolvedAgentRuntimeContext["traceLog"],
  invocationId: string,
  runId?: string,
  trace?: NonNullable<ResolvedAgentRuntimeContext["trace"]>,
): NonNullable<ResolvedAgentRuntimeContext["traceLog"]> {
  const maxEntries = 1024
  const firstEntries: TraceEventLogEntry[] = []
  const tailEntries: Array<TraceEventLogEntry | undefined> = Array.from({ length: maxEntries / 2 })
  let count = 0
  let failure: TraceEventLogEntry | undefined
  let terminal: TraceEventLogEntry | undefined
  const pendingEntries: TraceEventLogEntry[] = []
  const retainedEntries = () => {
    const tail = tailEntries.filter(entry => entry !== undefined).sort((left, right) => left.sequence - right.sequence)
    const evidence = [...new Map([failure, terminal].filter(entry => entry !== undefined).map(entry => [entry.sequence, entry])).values()]
    const evidenceSequences = new Set(evidence.map(entry => entry.sequence))
    const retainedTail = tail.filter(entry => !evidenceSequences.has(entry.sequence)).slice(-(tailEntries.length - evidence.length))
    const retained = count <= maxEntries ? [...firstEntries, ...tail] : [...firstEntries, ...retainedTail, ...evidence]
    return [...new Map(retained.map(entry => [entry.sequence, entry])).values()]
      .sort((left, right) => left.sequence - right.sequence)
  }
  const traceLog = {
    async append(event: Parameters<NonNullable<ResolvedAgentRuntimeContext["traceLog"]>["append"]>[0]) {
      const correlated = agentInvocationTraceEvent(event, invocationId, runId, trace)
      const normalized = await createTraceEventLog({ content: "content" }).append(correlated)
      const entry = { ...normalized, sequence: count + 1 }
      pendingEntries.push(entry)
      if (count < maxEntries / 2) firstEntries.push(entry)
      else tailEntries[(count - maxEntries / 2) % tailEntries.length] = entry
      const isFailure = entry.name === "run.error" || (entry.name === "agent.stream.error" && entry.attributes?.["error.recoverable"] !== true)
      if (isFailure) failure = entry
      if (entry.name === "agent.invocation.cancelled" || entry.name === "agent.invocation.finish" || entry.name === "run.finish" || entry.name === "agent.invocation.error" || isFailure) terminal = entry
      count += 1
      await destination?.append(correlated)
      return entry
    },
    entries: retainedEntries,
  }
  Object.defineProperty(traceLog, agentTelemetryPendingEntriesSymbol, {
    value: {
      compact() {
        pendingEntries.splice(0, pendingEntries.length, ...retainedEntries())
      },
      entries: () => pendingEntries,
      release(sequence: number) {
        const retainedIndex = pendingEntries.findIndex(entry => entry.sequence > sequence)
        pendingEntries.splice(0, retainedIndex < 0 ? pendingEntries.length : retainedIndex)
      },
    },
  })
  if (destination && agentInvocationJournalTraceLogSymbol in destination) {
    Object.defineProperty(traceLog, agentInvocationJournalTraceLogSymbol, { value: true })
  }
  if (destination && agentInvocationJournalContentTraceLogSymbol in destination) {
    Object.defineProperty(traceLog, agentInvocationJournalContentTraceLogSymbol, { value: true })
  }
  return traceLog
}

const agentTelemetryPendingEntriesSymbol = Symbol("vitehub.agent.telemetry.pendingEntries")

type AgentTelemetryPendingJournal = {
  compact: () => void
  entries: () => TraceEventLogEntry[]
  release: (sequence: number) => void
}

function pendingTelemetryJournal(
  traceLog: NonNullable<ResolvedAgentRuntimeContext["traceLog"]>,
): AgentTelemetryPendingJournal | undefined {
  // SAFETY: Only agentContentTraceLog installs this private journal and owns its methods.
  return (traceLog as typeof traceLog & {
    [agentTelemetryPendingEntriesSymbol]?: AgentTelemetryPendingJournal
  })[agentTelemetryPendingEntriesSymbol]
}

function agentTelemetryTraceEvents(traceLog: NonNullable<ResolvedAgentRuntimeContext["traceLog"]>): TraceEventLogEntry[] {
  const retained = traceLog.entries()
  const pending = pendingTelemetryJournal(traceLog)?.entries() || []
  return [...new Map([...retained, ...pending].map(entry => [entry.sequence, entry])).values()]
    .sort((left, right) => left.sequence - right.sequence)
}

export function agentCapabilityTelemetry(
  capabilities: readonly AgentCapabilityDefinition[] | undefined,
): AgentCapabilityRegistries["telemetry"] {
  return normalizeCapabilities(capabilities || []).flatMap(capability => capability.telemetry
    ? [{ capabilityId: capability.id, registration: capability.telemetry }]
    : [])
}

export interface AgentTelemetryContentPolicy {
  content: boolean
  inputs: boolean
  outputs: boolean
  errors: boolean
  messageInputs: boolean
  messageOutputs: boolean
  systemInstructions: boolean
  toolInputs: boolean
  toolOutputs: boolean
  tools: boolean
}

export function agentTelemetryContentPolicy(content: AgentTelemetryContentOptions | boolean | undefined): AgentTelemetryContentPolicy {
  const options = typeof content === "boolean"
    ? { content, errors: content, messages: content, systemInstructions: content, toolCalls: content, tools: content }
    : content || {}
  return {
    content: options.content ?? (options.inputs === true && options.outputs === true),
    inputs: (options.content ?? options.inputs) === true,
    outputs: (options.content ?? options.outputs) === true,
    errors: options.errors === true,
    messageInputs: (options.messages ?? options.inputs) === true,
    messageOutputs: (options.messages ?? options.outputs) === true,
    systemInstructions: (options.systemInstructions ?? options.instructions) === true,
    toolInputs: (options.toolCalls ?? options.inputs) === true,
    toolOutputs: (options.toolCalls ?? options.outputs) === true,
    tools: (options.tools ?? options.instructions) === true,
  }
}

export function agentTelemetryUsesContent(registration: { content?: AgentTelemetryContentOptions | boolean }): boolean {
  return Object.values(agentTelemetryContentPolicy(registration.content)).some(Boolean)
}

const errorAttributeKeys = new Set(["error.message", "error.stack", "exception.stacktrace", "tool.error"])


export function selectedToolOutput(policy: AgentTelemetryContentPolicy, attributes: Record<string, unknown> | undefined, failed: boolean): boolean {
  return policy.toolOutputs && (policy.errors || (!failed && attributes?.["tool.error"] == null && attributes?.["error.message"] == null))
}

export function selectedGenAiContent(key: string, policy: AgentTelemetryContentPolicy): boolean | undefined {
  switch (key) {
    case "gen_ai.input.messages":
    case "gen_ai.prompt": return policy.messageInputs
    case "gen_ai.output.messages":
    case "gen_ai.completion": return policy.messageOutputs
    case "gen_ai.system_instructions": return policy.systemInstructions
    case "gen_ai.tool.definitions": return policy.tools
    case "gen_ai.tool.call.arguments": return policy.toolInputs
    case "gen_ai.tool.call.result": return policy.toolOutputs
    default: return undefined
  }
}

function allowedAgentTelemetryContent(key: string, policy: AgentTelemetryContentPolicy): boolean {
  const selected = selectedGenAiContent(key, policy)
  if (selected !== undefined) return selected
  if (errorAttributeKeys.has(key)) return policy.errors
  if (!isTraceContentAttributeKey(key)) return false
  if (key === "tool.input" || key === "approval.input") return policy.toolInputs
  if (key === "tool.output") return policy.toolOutputs
  if (key === "input" || key.startsWith("input.")) return policy.messageInputs
  if (key === "message.content" || key === "output" || key.startsWith("output.") || key === "result" || key.startsWith("result.") || key === "channel.effect.content" || key === "vitehub.activity.body") return policy.messageOutputs
  return false
}

type AgentTelemetryMessageContentClass = "messageInputs" | "messageOutputs" | "systemInstructions"

function agentTelemetryMessageContentClass(value: unknown): AgentTelemetryMessageContentClass | undefined {
  try {
    if (!value || typeof value !== "object") return
    // SAFETY: The guarded record is read only to classify its finite public role contract.
    const role = (value as { role?: unknown }).role
    if (role === "user") return "messageInputs"
    if (role === "assistant" || role === "tool") return "messageOutputs"
    if (role === "system") return "systemInstructions"
  }
  catch {
    return undefined
  }
}

function agentTelemetryMessagesForContent(
  value: unknown,
  policy: AgentTelemetryContentPolicy,
): unknown[] | undefined {
  if (!Array.isArray(value)) return
  const selected = value.filter((message) => {
    const contentClass = agentTelemetryMessageContentClass(message)
    return contentClass !== undefined && policy[contentClass]
  }).map(message => selectedHistoryMessage(message, policy)).filter(Boolean)
  return selected.length ? selected : undefined
}

function agentTelemetryAttributeForContent(
  key: string,
  value: unknown,
  policy: AgentTelemetryContentPolicy,
): { selected: true, value: unknown } | undefined {
  if (driverMessageKeys.has(key)) {
    if (!selectedGenAiContent(key, policy)) return
    const messages = driverMessages(value, policy)
    return messages === undefined ? undefined : { selected: true, value: messages }
  }
  if (key === "input.messages") {
    const messages = agentTelemetryMessagesForContent(value, policy)
    return messages ? { selected: true, value: messages } : undefined
  }
  if (key === "input.prompt" && Array.isArray(value)) {
    const messages = agentTelemetryMessagesForContent(value, policy)
    return messages ? { selected: true, value: messages } : undefined
  }
  if (key === "input.trigger.message" || (key === "input.message" && typeof value !== "string")) {
    const message = agentTelemetryMessagesForContent([value], policy)?.[0]
    return message ? { selected: true, value: message } : undefined
  }
  return allowedAgentTelemetryContent(key, policy) ? { selected: true, value } : undefined
}

type AgentTelemetryContentClass = "inputs" | "outputs" | "content" | "systemInstructions"

function agentTelemetryContentClass(path: string): AgentTelemetryContentClass | undefined {
  const parts = path
    .replace(/([a-z0-9])([A-Z])/g, "$1.$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  if (parts.some(part => part === "instruction" || part === "instructions")) return "systemInstructions"
  if (parts.some(part => part === "input" || part === "inputs" || part === "prompt" || part === "prompts" || part === "request" || part === "args")) return "inputs"
  if (parts.some(part => part === "output" || part === "outputs" || part === "response" || part === "result" || part === "text" || part === "title")) return "outputs"
  return isTraceContentAttributeKey(path) ? "content" : undefined
}

function agentTelemetryMetadataForContent(
  value: AgentInspectionValue,
  policy: AgentTelemetryContentPolicy,
  path = "",
): AgentInspectionValue | undefined {
  if (Array.isArray(value)) {
    return value.flatMap((child) => {
      const selected = agentTelemetryMetadataForContent(child, policy, path)
      return selected === undefined ? [] : [selected]
    })
  }
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    const childPath = path ? `${path}.${key}` : key
    const contentClass = agentTelemetryContentClass(childPath)
    if (contentClass && !policy[contentClass]) return []
    const selected = agentTelemetryMetadataForContent(child, policy, childPath)
    return selected === undefined ? [] : [[key, selected]]
  }))
}

export function agentTelemetryConfigurationForContent(
  configuration: AgentTelemetryConfiguration,
  options: AgentTelemetryContentOptions | boolean | undefined,
): AgentTelemetryConfiguration {
  const policy = agentTelemetryContentPolicy(options)
  const { instructions, tools, ...metadata } = configuration
  return {
    ...metadata,
    capabilities: configuration.capabilities?.map(({ inspection, ...capability }) => ({
      ...capability,
      ...(inspection ? { inspection: policy.systemInstructions && policy.content ? inspection : { label: inspection.label } } : {}),
      ...(capability.metadata ? {
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          metadata: agentTelemetryMetadataForContent(capability.metadata, policy) as Record<string, AgentInspectionValue>,
        } : {}),
    })),
    ...(policy.systemInstructions && instructions ? { instructions } : {}),
    ...(tools ? { tools: policy.tools ? tools : tools.map(({ capabilityId, icon, label, name }) => ({ name, ...(capabilityId ? { capabilityId } : {}), ...(icon ? { icon } : {}), ...(label ? { label } : {}) })) } : {}),
  }
}


function withAgentTelemetryContentAttributes(
  safe: Record<string, unknown> | undefined,
  full: Record<string, unknown> | undefined,
  policy: AgentTelemetryContentPolicy,
  failed: boolean,
): Record<string, unknown> {
  const { "content.omitted": _omitted, ...safeAttributes } = safe || {}
  const allowedEntries = Object.entries(full || {}).flatMap(([key, value]) => {
    if ((key === "tool.output" || key === "gen_ai.tool.call.result") && !selectedToolOutput(policy, full, failed)) return []
    if (key === "message.content" && full?.["message.role"] !== undefined) {
      const contentClass = agentTelemetryMessageContentClass({ role: full?.["message.role"] })
      return contentClass !== undefined && policy[contentClass] ? [[key, value] as const] : []
    }
    const selected = agentTelemetryAttributeForContent(key, value, policy)
    return selected ? [[key, selected.value] as const] : []
  })
  const allowedKeys = new Set(allowedEntries.map(([key]) => key))
  const omitted = Array.isArray(safe?.["content.omitted"])
    ? safe["content.omitted"].filter(key => typeof key !== "string" || !allowedKeys.has(key))
    : undefined
  return {
    ...safeAttributes,
    ...Object.fromEntries(allowedEntries),
    ...(omitted?.length ? { "content.omitted": omitted } : {}),
  }
}

function withAgentTelemetryContent(
  metadata: readonly OpenTelemetrySpanView[],
  content: readonly OpenTelemetrySpanView[],
  options: AgentTelemetryContentOptions | boolean,
): OpenTelemetrySpanView[] {
  const policy = agentTelemetryContentPolicy(options)
  return metadata.map((span, index) => {
    const full = content[index]
    if (!full) return span
    return {
      ...span,
      attributes: withAgentTelemetryContentAttributes(span.attributes, full.attributes, policy, full.status.code === "ERROR"),
      events: span.events?.map((event, eventIndex) => ({
        ...event,
        attributes: withAgentTelemetryContentAttributes(event.attributes, full.events?.[eventIndex]?.attributes, policy, event.name === "agent.tool.error"),
      })),
    }
  })
}


function withAgentTelemetryLogContent(
  metadata: readonly OpenTelemetryLogRecordView[],
  content: readonly OpenTelemetryLogRecordView[],
  options: AgentTelemetryContentOptions | boolean,
): OpenTelemetryLogRecordView[] {
  const policy = agentTelemetryContentPolicy(options)
  return metadata.map((record, index) => ({
    ...record,
    attributes: withAgentTelemetryContentAttributes(record.attributes, content[index]?.attributes, policy, record.eventName === "agent.tool.error"),
  }))
}

function agentTelemetryConfigurationLogRecord(
  invocationId: string,
  configuration: AgentTelemetryConfiguration,
  correlation: OpenTelemetryLogRecordView,
): OpenTelemetryLogRecordView {
  return {
    attributes: {
      "agent.invocation.id": invocationId,
      "vitehub.activity.owner": "vitehub",
      "vitehub.activity.phase": "setup",
      "vitehub.agent.configuration": configuration,
      ...(configuration.fingerprint ? { "vitehub.agent.configuration.fingerprint": configuration.fingerprint } : {}),
      "vitehub.event.sequence": 0,
      "vitehub.event.type": "capability",
    },
    eventName: "vitehub.agent.configured",
    spanId: correlation.spanId,
    time: correlation.time,
    traceId: correlation.traceId,
  }
}

function agentTelemetryConfigurationValue(
  context: AgentInvocationContextStore,
  registration: AgentCapabilityRegistries["telemetry"][number]["registration"],
): AgentTelemetryConfiguration | undefined {
  const configuration = getAgentTelemetryConfiguration(context)?.value
  return configuration
    ? agentTelemetryConfigurationForContent(configuration, registration.content)
    : undefined
}

function agentTelemetryCorrelationRecord(
  events: readonly TraceEventLogEntry[],
  registration: AgentCapabilityRegistries["telemetry"][number]["registration"],
): OpenTelemetryLogRecordView | undefined {
  const first = events[0]
  const last = events.at(-1)
  if (!first || !last) return
  const correlationEvents = first === last ? [first] : [first, last]
  const metadataRecords = traceEventsToOpenTelemetryLogRecords(correlationEvents, { content: "metadata" })
  const records = registration.content && agentTelemetryUsesContent(registration)
    ? withAgentTelemetryLogContent(
        metadataRecords,
        traceEventsToOpenTelemetryLogRecords(correlationEvents, { content: "content" }),
        registration.content,
      )
    : metadataRecords
  return records.at(-1)
}

async function exportAgentTelemetryTraces<TRuntimeConfig extends AgentRuntimeConfig>(
  telemetry: AgentCapabilityRegistries["telemetry"],
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  context: AgentInvocationContextStore,
  agent: { name?: string, version?: string },
  invocationId: string,
  liveLogCursors?: Map<AgentCapabilityRegistries["telemetry"][number], number>,
  configurationDelivered?: Set<AgentCapabilityRegistries["telemetry"][number]>,
  incompleteLiveDelivery?: Set<AgentCapabilityRegistries["telemetry"][number]>,
): Promise<void> {
  if (!telemetry.length || !runtime.traceLog) return
  const events = agentTelemetryTraceEvents(runtime.traceLog).filter(event => event.attributes?.["agent.invocation.id"] === invocationId)
  const runs = deriveTraceRuns(events)
  const id = runtime.run?.runId || runtime.trace?.id
  const run = (id ? runs.find(candidate => candidate.id === id) : undefined) || (runs.length === 1 ? runs[0] : undefined)
  if (!run || run.status === "running") return
  const name = agentInvocationName(agent, runtime)
  const configuration = getAgentTelemetryConfiguration(context)
  const model = configuration?.value.driver.model
  const provider = model?.provider || configuration?.value.driver.provider
  let modelCallId: string | undefined
  const spanEvents = run.events.map(event => {
    const callId = event.attributes?.["model.call.id"]
    if (event.name === "agent.model.call.start" && typeof callId === "string") modelCallId = callId
    if (!modelCallId || event.name !== "agent.message.delta") return event
    return { ...event, attributes: { ...event.attributes, "message.model.call.id": modelCallId } }
  })
  const metadataSpans = traceEventsToOpenTelemetrySpans(spanEvents, { content: "metadata" })
  let contentSpans: OpenTelemetrySpanView[] | undefined
  const terminalSequence = run.events.at(-1)!.sequence
  const exports = await Promise.allSettled(telemetry.map(async (item) => {
    const { capabilityId, registration } = item
    const selectedSpans = registration.content && agentTelemetryUsesContent(registration)
      ? withAgentTelemetryContent(
          metadataSpans,
          contentSpans ||= traceEventsToOpenTelemetrySpans(spanEvents, { content: "content" }),
          registration.content,
        )
      : metadataSpans
    const baseSpans = selectedSpans.map((span, index) => index
      ? span
      : {
          ...span,
          attributes: {
            ...span.attributes,
            "gen_ai.operation.name": "invoke_agent",
            ...(name ? { "gen_ai.agent.name": name, "vitehub.agent.name": name } : {}),
            ...(agent.version ? { "gen_ai.agent.version": agent.version, "vitehub.agent.version": agent.version } : {}),
            ...(provider ? { "gen_ai.provider.name": provider } : {}),
            ...(model?.id ? { "gen_ai.request.model": model.id } : {}),
            "vitehub.runtime.name": runtime.runtime,
          },
        })
    const configurationValue = agentTelemetryConfigurationValue(context, registration)
    const configuredSpans = configurationValue && baseSpans[0]
      ? baseSpans.map((span, index) => index
        ? span
        : {
            ...span,
            events: [
              {
                attributes: {
                  "vitehub.activity.owner": "vitehub",
                  "vitehub.activity.phase": "setup",
                  "vitehub.agent.configuration": configurationValue,
                  ...(configurationValue.fingerprint ? { "vitehub.agent.configuration.fingerprint": configurationValue.fingerprint } : {}),
                },
                name: "vitehub.agent.configured",
                time: span.startTime,
              },
              ...(span.events || []),
            ],
          })
      : baseSpans
    const spans = registration.live
      && !incompleteLiveDelivery?.has(item)
      && (liveLogCursors?.get(item) || 0) >= terminalSequence
      ? configuredSpans.map((span, index) => ({
          ...span,
          events: !index && configurationValue && !configurationDelivered?.has(item)
            ? span.events?.slice(0, 1)
            : undefined,
        }))
      : configuredSpans
    try {
      await registration.exporter({ agent: { ...(name ? { name } : {}), ...(agent.version ? { version: agent.version } : {}) }, run: runtime.run, runtime, signal: "traces", spans })
    }
    catch (error) {
      throw agentTelemetryCapabilityError(capabilityId, error)
    }
  }))
  throwAgentTelemetryFailures(exports)
}

async function exportAgentTelemetryLogs<TRuntimeConfig extends AgentRuntimeConfig>(
  telemetry: AgentCapabilityRegistries["telemetry"],
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  context: AgentInvocationContextStore,
  agent: { name?: string, version?: string },
  invocationId: string,
  throughSequence: number,
  cursors: Map<AgentCapabilityRegistries["telemetry"][number], number>,
  configurationDelivered: Set<AgentCapabilityRegistries["telemetry"][number]>,
  incompleteDelivery: Set<AgentCapabilityRegistries["telemetry"][number]>,
  includeConfiguration = false,
): Promise<void> {
  if (!telemetry.length || !runtime.traceLog) return
  const name = agentInvocationName(agent, runtime)
  const invocationEvents = agentTelemetryTraceEvents(runtime.traceLog).filter(event => event.sequence <= throughSequence
    && event.attributes?.["agent.invocation.id"] === invocationId)
  const exports = await Promise.allSettled(telemetry.map(async (item) => {
    const { capabilityId, registration } = item
    const configurationValue = agentTelemetryConfigurationValue(context, registration)
    let afterSequence = cursors.get(item) || 0
    while (true) {
      const nextIndex = invocationEvents.findIndex(event => event.sequence > afterSequence)
      if (nextIndex < 0) return
      const remainingCount = invocationEvents.length - nextIndex
      const needsConfiguration = includeConfiguration && configurationValue && !configurationDelivered.has(item)
      const reservesConfigurationSlot = needsConfiguration && remainingCount <= agentTelemetryMaxBatchSize
      const finalBatchIncludesConfiguration = needsConfiguration && remainingCount < agentTelemetryMaxBatchSize
      const eventLimit = reservesConfigurationSlot ? agentTelemetryMaxBatchSize - 1 : agentTelemetryMaxBatchSize
      const events = invocationEvents.slice(nextIndex, nextIndex + eventLimit)
      const anchor = invocationEvents[0]
      const conversionEvents = anchor && anchor.sequence <= afterSequence ? [anchor, ...events] : events
      const currentRecords = (records: OpenTelemetryLogRecordView[]) => records.filter(record => {
        const sequence = record.attributes?.["vitehub.event.sequence"]
        return typeof sequence === "number" && sequence > afterSequence
      })
      const metadataRecords = currentRecords(traceEventsToOpenTelemetryLogRecords(conversionEvents, { content: "metadata" }))
      const records = registration.content && agentTelemetryUsesContent(registration)
        ? withAgentTelemetryLogContent(
            metadataRecords,
            currentRecords(traceEventsToOpenTelemetryLogRecords(conversionEvents, { content: "content" })),
            registration.content,
          )
        : metadataRecords
      const configuredRecords = configurationValue && finalBatchIncludesConfiguration && records[0]
        ? [agentTelemetryConfigurationLogRecord(invocationId, configurationValue, records[0]), ...records]
        : records
      try {
        await registration.exporter({
          agent: { ...(name ? { name } : {}), ...(agent.version ? { version: agent.version } : {}) },
          records: configuredRecords,
          run: runtime.run,
          runtime,
          signal: "logs",
        })
      }
      catch (error) {
        throw agentTelemetryCapabilityError(capabilityId, error)
      }
      afterSequence = events.at(-1)!.sequence
      cursors.set(item, afterSequence)
      if (finalBatchIncludesConfiguration) configurationDelivered.add(item)
    }
  }))
  if (exports.some(result => result.status === "rejected")) {
    exports.forEach((result, index) => {
      if (result.status === "rejected") incompleteDelivery.add(telemetry[index]!)
    })
    pendingTelemetryJournal(runtime.traceLog)?.compact()
  }
  throwAgentTelemetryFailures(exports)
  const deliveredThrough = Math.min(...telemetry.map(item => cursors.get(item) || 0))
  if (Number.isFinite(deliveredThrough)) pendingTelemetryJournal(runtime.traceLog)?.release(deliveredThrough)
}

async function exportAgentTelemetryConfiguration<TRuntimeConfig extends AgentRuntimeConfig>(
  telemetry: AgentCapabilityRegistries["telemetry"],
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  context: AgentInvocationContextStore,
  agent: { name?: string, version?: string },
  invocationId: string,
  cursors: Map<AgentCapabilityRegistries["telemetry"][number], number>,
  configurationDelivered: Set<AgentCapabilityRegistries["telemetry"][number]>,
): Promise<void> {
  if (!telemetry.length || !runtime.traceLog) return
  const name = agentInvocationName(agent, runtime)
  const events = runtime.traceLog.entries().filter(event => event.attributes?.["agent.invocation.id"] === invocationId)
  const terminalSequence = events.at(-1)?.sequence
  if (terminalSequence === undefined) return
  const exports = await Promise.allSettled(telemetry.map(async (item) => {
    if (configurationDelivered.has(item) || (cursors.get(item) || 0) < terminalSequence) return
    const { capabilityId, registration } = item
    const configuration = agentTelemetryConfigurationValue(context, registration)
    const correlation = agentTelemetryCorrelationRecord(events, registration)
    if (!configuration || !correlation) return
    try {
      await registration.exporter({
        agent: { ...(name ? { name } : {}), ...(agent.version ? { version: agent.version } : {}) },
        records: [agentTelemetryConfigurationLogRecord(invocationId, configuration, correlation)],
        run: runtime.run,
        runtime,
        signal: "logs",
      })
    }
    catch (error) {
      throw agentTelemetryCapabilityError(capabilityId, error)
    }
    configurationDelivered.add(item)
  }))
  throwAgentTelemetryFailures(exports)
}

function throwAgentTelemetryFailures(exports: PromiseSettledResult<void>[]): void {
  const failures = exports.flatMap(result => result.status === "rejected" ? [result.reason] : [])
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, "Multiple Agent telemetry exports failed.")
}

function agentTelemetryCapabilityError(capabilityId: string, cause: unknown) {
  return Object.assign(agentDiagnostics.AGENT_R0890({ cause, message: `[vitehub] Capability "${capabilityId}" telemetry export failed.` }), { capabilityId })
}

function telemetryCapabilityId(error: unknown): string | undefined {
  return isRuntimeRecord(error) && error.code === "AGENT_R0890" && typeof error.capabilityId === "string" ? error.capabilityId : undefined
}

function reportAgentTelemetryFailure<TRuntimeConfig extends AgentRuntimeConfig>(
  error: unknown,
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  agent: { name?: string, version?: string },
  invocationId: string,
  phase: "live" | "terminal",
): void {
  const capabilityId = telemetryCapabilityId(error)
  const failure = capabilityId !== undefined && error instanceof Error ? error.cause : error
  const name = agentInvocationName(agent, runtime)
  const capabilityIds = error instanceof AggregateError
    ? error.errors.flatMap(item => telemetryCapabilityId(item) ?? [])
    : []
  console.error({
    agent: { ...(name ? { name } : {}), ...(agent.version ? { version: agent.version } : {}) },
    ...(capabilityId !== undefined ? { capability_id: capabilityId } : {}),
    ...(capabilityIds.length ? { capability_ids: capabilityIds } : {}),
    component: "@vite-hub/agent",
    error: normalizeRuntimeDiagnosticError(failure, { includeStack: true }),
    event: "agent.telemetry.export.failed",
    invocation_id: invocationId,
    phase,
    ...(runtime.run?.runId ? { run_id: runtime.run.runId } : {}),
    runtime: runtime.runtime,
    timestamp: new Date().toISOString(),
  })
}

export function scheduleAgentTelemetry<TRuntimeConfig extends AgentRuntimeConfig>(
  telemetry: AgentCapabilityRegistries["telemetry"],
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  context: AgentInvocationContextStore,
  agent: { name?: string, version?: string },
  invocationId: string,
): Promise<void> | undefined {
  if (!telemetry.length || !runtime.traceLog) return
  const task = Promise.resolve()
    .then(() => exportAgentTelemetryTraces(telemetry, runtime, context, agent, invocationId))
    .catch(error => reportAgentTelemetryFailure(error, runtime, agent, invocationId, "terminal"))
  registerAgentBackgroundTask(runtime, task)
  return task
}

export interface AgentTelemetryScheduler {
  changed: (entry: TraceEventLogEntry) => void
  finish: () => void
}

const agentTelemetryBatchDelayMs = 5_000
const agentTelemetryMaxBatchSize = 512

export function createAgentTelemetryScheduler<TRuntimeConfig extends AgentRuntimeConfig>(
  telemetry: AgentCapabilityRegistries["telemetry"],
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  context: AgentInvocationContextStore,
  agent: { name?: string, version?: string },
  invocationId: string,
): AgentTelemetryScheduler {
  const liveTelemetry = telemetry.filter(({ registration }) => registration.live === true)
  const cursors = new Map<AgentCapabilityRegistries["telemetry"][number], number>()
  const configurationDelivered = new Set<AgentCapabilityRegistries["telemetry"][number]>()
  const incompleteLiveDelivery = new Set<AgentCapabilityRegistries["telemetry"][number]>()
  let finished = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let exports = Promise.resolve()
  let liveLogsQueued = false
  let pendingCount = 0
  let pendingThroughSequence: number | undefined
  const queue = (phase: "live" | "terminal", task: () => Promise<void>) => {
    exports = exports
      .then(task)
      .catch(error => reportAgentTelemetryFailure(error, runtime, agent, invocationId, phase))
    registerAgentBackgroundTask(runtime, exports)
  }
  const flushLogs = () => {
    if (!liveTelemetry.length || pendingThroughSequence === undefined || liveLogsQueued) return
    liveLogsQueued = true
    queue("live", async () => {
      try {
        while (pendingThroughSequence !== undefined) {
          const throughSequence = pendingThroughSequence
          const phase = finished ? "terminal" : "live"
          pendingCount = 0
          pendingThroughSequence = undefined
          await exportAgentTelemetryLogs(liveTelemetry, runtime, context, agent, invocationId, throughSequence, cursors, configurationDelivered, incompleteLiveDelivery, finished)
            .catch(error => reportAgentTelemetryFailure(error, runtime, agent, invocationId, phase))
        }
      }
      finally {
        liveLogsQueued = false
        flushLogs()
      }
    })
  }
  return {
    changed(entry) {
      if (finished || !liveTelemetry.length) return
      pendingCount += 1
      pendingThroughSequence = Math.max(pendingThroughSequence || 0, entry.sequence)
      if (pendingCount >= agentTelemetryMaxBatchSize) {
        if (timer) clearTimeout(timer)
        timer = undefined
        flushLogs()
        return
      }
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        if (!finished) flushLogs()
      }, agentTelemetryBatchDelayMs)
      // SAFETY: Node timers expose unref while browser timers are numbers, so this optional method is feature-detected.
      const unref = (timer as { unref?: () => void }).unref
      if (unref) unref.call(timer)
    },
    finish() {
      if (finished) return
      finished = true
      if (timer) clearTimeout(timer)
      timer = undefined
      flushLogs()
      if (liveTelemetry.length) queue("terminal", () => exportAgentTelemetryConfiguration(
        liveTelemetry,
        runtime,
        context,
        agent,
        invocationId,
        cursors,
        configurationDelivered,
      ))
      if (telemetry.length) queue("terminal", () => exportAgentTelemetryTraces(
        telemetry,
        runtime,
        context,
        agent,
        invocationId,
        cursors,
        configurationDelivered,
        incompleteLiveDelivery,
      ))
    },
  }
}
