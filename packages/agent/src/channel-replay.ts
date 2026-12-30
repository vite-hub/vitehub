import { createExecutionContext, createRuntimeContext } from "@vite-hub/runtime"

import { agentDiagnostics } from "./runtime-diagnostics.ts"
import { agentErrorMessage } from "./agent-error.ts"
import { channelsConsoleHost } from "./channels-console-host.ts"
import "./index.ts"
import { channelItemRetryFailure, gmailRetriesAnnotation, isInlineChannelItemReservation, isPendingGmailRetry, reserveAgentChannelItem, reservedAgentInvocationJournal } from "./internal/channel-item-reservation.ts"
import { runAgentWithContext } from "./internal/agent-run.ts"
import { agentDefinitionEnvIdentity } from "./internal/agent-definition-identity.ts"
import { agentInvocationId, type AgentInvocationSummary, exclusiveAgentInvocation, inheritedAgentInvocationClaim, type AgentInvocationJournal, type AgentInvocationRecordStatus, pendingAgentInvocationAnnotation, pendingAgentInvocationAnnotations } from "./invocations.ts"
import { agentInvocationName } from "./internal/agent-invocation-name.ts"
import { loadAgentHost } from "#vitehub/agent/registry"
import { agentHostCapabilities } from "./internal/host-capabilities.ts"
import { channelMessageRunId } from "./internal/channel-run-id.ts"
import { getAgentChannelStatusDefinition, type AgentChannelStatusDefinition } from "./internal/channel-status.ts"
import { agentEnvIdentity } from "./internal/env-identity.ts"
import { gmailConnectionHistory, gmailHistoryIdPages } from "./internal/gmail-history.ts"
import { isGmailConnectionError } from "@vite-hub/channels/server/internal/gmail"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { replayCapabilitiesKey } from "./internal/workflow-execution.ts"
import { readWorkflowJournalName, setWorkflowJournalName } from "./internal/workflow-journal-name.ts"
import { agentToolJsonSchema } from "./tool-schema.ts"
import { agentChannelOptions } from "./internal/agent-definition-options.ts"
import { isResolvedAgentTriggerHandledInvocation, prepareAgentTriggerInvocation, resolveAgentTriggerInvocation } from "./trigger-runtime.ts"

import type {
  AgentChannelDefinition,
  AgentChannelDispatchItem,
  AgentChannelDispatchOptions,
  AgentChannelHistory,
  AgentChannelHistoryQuery,
  AgentInvoker,
  AgentInput,
  AgentRuntimeConfig,
  AgentRuntimeContext,
  ResolvedAgentRuntimeContext,
} from "./types.ts"

export { channelMessageRunId }

export interface ReplayChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /** Invoker supplied by a verified host entry point. */
  invoker?: AgentInvoker
  /** Continue from the `nextCursor` of an earlier replay. */
  cursor?: string
  /** Record Channel message writes in the trace instead of calling the provider. */
  dryRun?: boolean
  /** Replay items that already have an Invocation. Each replayed item gets a new Invocation ID. */
  force?: boolean
  /** Label recorded as triggeredBy on each replayed Invocation. Non-empty, at most 512 characters. */
  label?: string
  /** Maximum number of history items to read. Omit it to read every page. */
  limit?: number
  /** Collection query, validated by the Collection's query schema. */
  query?: AgentChannelHistoryQuery
  /** Runtime Context for the Invocations. Omit it outside a host request. */
  runtime?: AgentRuntimeContext<TRuntimeConfig>
  /** Stops the replay before the next history page. */
  signal?: AbortSignal
}

export type ReplayChannelItemStatus = "completed" | "failed" | "queued" | "skipped" | "started"

export interface ReplayChannelItem {
  /** Error message when `status` is `failed`. */
  error?: string
  /** The Invocation run ID. */
  id: string
  /** Journal status when the item was skipped because its Invocation already exists. */
  invocationStatus?: AgentInvocationRecordStatus
  key: string
  /**
   * What the Agent returned for a `completed` item, such as the structured result of `driver.ask`.
   * Only `replayChannel()` and `context.dispatch()` callers get it; the replay HTTP route leaves it out.
   */
  output?: unknown
  /**
   * Why the item was skipped: an existing Invocation, the trigger answered without an Invocation, the delivery was
   * already queued, or its `order.version` was not newer than the last one admitted for its `order.key`.
   */
  reason?: "duplicate" | "existing" | "handled" | "stale"
  status: ReplayChannelItemStatus
}

export interface ReplayChannelResult {
  failed: number
  items: ReplayChannelItem[]
  /** Pass it as `cursor` to continue. `null` when the history has no more items. */
  nextCursor: string | null
  /** Items that started an Invocation. A Workflow runtime reports them as `started`; inline runs as `completed`; queued dispatch as `queued`. */
  processed: number
  skipped: number
}

export interface ChannelHistoryDescription {
  channel: string
  /** JSON Schema of the Collection query input, when the query schema supports conversion. */
  query?: Record<string, unknown>
  trigger: string
}

interface ResolvedChannelHistory {
  defaultOrigin?: string
  history: AgentChannelHistory
  status?: AgentChannelStatusDefinition
  triggerId: string
  triggerName: string
}

function gmailChannelDefaultOrigin<TRuntimeConfig extends AgentRuntimeConfig>(
  definition: AgentChannelDefinition<TRuntimeConfig>,
  triggerName: string,
): string | undefined {
  return definition.kind === "gmail"
    && triggerName === "received"
    && definition.history
    && gmailHistoryIdPages.has(definition.history.collection)
    ? "gmail"
    : undefined
}

function resolveChannelHistory<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  channel: string,
): ResolvedChannelHistory {
  const channels = agentChannelOptions(agent)
  const definition = Object.hasOwn(channels, channel) ? channels[channel] : undefined
  if (!definition) {
    throw agentDiagnostics.AGENT_CHANNEL_NOT_FOUND({ channel })
  }
  const history = definition.history
  if (!history) {
    throw agentDiagnostics.AGENT_CHANNEL_HISTORY_MISSING({ channel })
  }
  const triggerNames = Object.keys(definition.triggers || {})
  const triggerName = history.trigger
  if (triggerName === undefined) {
    if (triggerNames.length !== 1) throw agentDiagnostics.AGENT_R0933({ message: `[vitehub] Channel "${channel}" history requires an explicit trigger when the Channel has ${triggerNames.length} triggers.` })
    const resolvedTrigger = triggerNames[0]!
    return { defaultOrigin: gmailChannelDefaultOrigin(definition, resolvedTrigger), history, status: getAgentChannelStatusDefinition(definition), triggerId: `${channel}.${resolvedTrigger}`, triggerName: resolvedTrigger }
  }
  if (typeof triggerName !== "string" || !triggerNames.includes(triggerName)) {
    throw agentDiagnostics.AGENT_CHANNEL_HISTORY_TRIGGER_UNKNOWN({ channel, triggers: triggerNames.join(", ") || "none" })
  }
  return { defaultOrigin: gmailChannelDefaultOrigin(definition, triggerName), history, status: getAgentChannelStatusDefinition(definition), triggerId: `${channel}.${triggerName}`, triggerName }
}

/** Describes a Channel history so a CLI can list the accepted query keys. */
export function describeChannelHistory<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  channel: string,
): ChannelHistoryDescription {
  const { history, triggerName } = resolveChannelHistory(agent, channel)
  let query: Record<string, unknown> | undefined
  try {
    query = history.collection.querySchema ? agentToolJsonSchema(history.collection.querySchema, "input") : undefined
  }
  catch {
    query = undefined
  }
  return { channel, ...(query ? { query } : {}), trigger: triggerName }
}

async function clearSkippedChannelItems<TRuntimeConfig extends AgentRuntimeConfig>(
  history: ResolvedChannelHistory,
  agentName: string | undefined,
  channel: string,
  runtime: AgentRuntimeContext<TRuntimeConfig>,
  ids: readonly string[],
): Promise<void> {
  const { status } = history
  const name = runtime.agentIdentity?.name ?? agentName
  const host = channelsConsoleHost()
  const handler = name ? host?.handlers[name] : undefined
  if (!status || !host || !name || !handler || !ids.length) return
  try {
    const request = runtime.request ?? new Request("http://vitehub.local/_vitehub/channels/replay")
    // SAFETY: A Cloudflare runtime context carries the Worker environment as a string-keyed record.
    const env = runtime.cloudflare?.env as Record<string, unknown> | undefined
    await status.clear(await handler.channelState(request, channel, host.options(name, env)), ids)
  }
  catch (error) {
    console.error(JSON.stringify({ error: agentErrorMessage(error).slice(0, 500), event: "skipped.clear.failed", scope: "vitehub.channel.replay" }))
  }
}

function assertReplayOptions<TRuntimeConfig extends AgentRuntimeConfig>(options: ReplayChannelOptions<TRuntimeConfig>): void {
  if (options.label !== undefined && (typeof options.label !== "string" || !options.label.trim() || options.label.length > 512)) {
    throw agentDiagnostics.AGENT_R0934({ message: "[vitehub] replayChannel() label must be a non-empty string of at most 512 characters." })
  }
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) {
    throw agentDiagnostics.AGENT_R0934({ message: "[vitehub] replayChannel() limit must be a positive integer." })
  }
  if (options.cursor !== undefined && (typeof options.cursor !== "string" || !options.cursor)) {
    throw agentDiagnostics.AGENT_R0934({ message: "[vitehub] replayChannel() cursor must be a non-empty string." })
  }
  if (options.query !== undefined && !isRuntimeRecord(options.query)) {
    throw agentDiagnostics.AGENT_R0934({ message: "[vitehub] replayChannel() query must be an object." })
  }
}

function assertItemKey(key: unknown, channel: string, source: string): string {
  if (typeof key !== "string" || !key.trim() || key.length > 512) {
    throw agentDiagnostics.AGENT_R0933({ message: `[vitehub] Channel "${channel}" ${source} must be a non-empty string of at most 512 characters.` })
  }
  return key
}

function createMemo(): AgentRuntimeContext["memo"] {
  const values = new Map<string, unknown>()
  return (key, create) => {
    if (!values.has(key)) values.set(key, create())
    // SAFETY: The creator and returned value share the type associated with this memo key.
    return values.get(key) as never
  }
}

function isWorkflowRun(value: unknown): boolean {
  return isRuntimeRecord(value) && typeof value.id === "string" && typeof value.driver === "string" && typeof value.status === "string"
}

function sameMetadataAnnotations(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): boolean {
  const leftEntries = left ? Object.entries(left) : []
  const rightEntries = new Map(right ? Object.entries(right) : [])
  if (leftEntries.length !== rightEntries.size) return false
  return leftEntries.every(([key, value]) => rightEntries.has(key) && Object.is(value, rightEntries.get(key)))
}

interface ChannelItemRun<TRuntimeConfig extends AgentRuntimeConfig> {
  invoker?: AgentInvoker
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>
  agentName?: string
  channel: string
  defaultOrigin?: string
  dryRun?: boolean
  force?: boolean
  label?: string
  gmailRetries?: number
  retryFailure?: (error: unknown) => boolean
  verifyWebhook?: false
  invocations: AgentInput<AgentRuntimeContext<TRuntimeConfig>>["invocations"]
  runtime: AgentRuntimeContext<TRuntimeConfig>
  triggerId: string
}

const channelItemConcurrency = 5

async function mapInBatches<T, R>(items: readonly T[], run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let nextIndex = 0
  const workerCount = Math.min(channelItemConcurrency, items.length)
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await run(items[index]!, index)
    }
  }))
  return results
}

type ChannelPrecheck = { error?: string, existing?: AgentInvocationSummary | undefined }

async function precheckChannelKeys<TRuntimeConfig extends AgentRuntimeConfig>(
  run: ChannelItemRun<TRuntimeConfig>,
  keys: readonly string[],
): Promise<Map<string, ChannelPrecheck>> {
  const { invocations } = run
  if (run.force || !invocations || !keys.length) return new Map()
  const entries = await Promise.all([...new Set(keys)].map(async (key) => {
    const stableId = channelMessageRunId(run.channel, key, run)
    return { invocationId: await agentInvocationId(stableId, run.agentName), key }
  }))
  if (typeof invocations.getSummaries === "function") {
    const summaries = await Promise.resolve().then(() => invocations.getSummaries(entries.map(entry => entry.invocationId))).catch(() => undefined)
    if (summaries) {
      const byId = new Map(summaries.map(summary => [summary.id, summary]))
      return new Map(entries.map(({ invocationId, key }) => [key, { existing: byId.get(invocationId) }]))
    }
  }
  return new Map<string, ChannelPrecheck>(await mapInBatches(entries, async ({ invocationId, key }) => {
    try {
      return [key, { existing: await invocations.getSummary(invocationId) }] as const
    }
    catch (error) {
      return [key, { error: agentErrorMessage(error) }] as const
    }
  }))
}

function isSkippableExistingInvocation(
  existing: AgentInvocationSummary | undefined,
  retryFailure?: (error: unknown) => boolean,
): existing is AgentInvocationSummary {
  const retryPending = retryFailure && existing?.status === "failed" && existing.retryPending === true
  return Boolean(existing && !retryPending && !((existing.status === "pending" || existing.status === "running") && existing.annotations?.[pendingAgentInvocationAnnotation] === true))
}

async function runChannelItem<TRuntimeConfig extends AgentRuntimeConfig>(
  run: ChannelItemRun<TRuntimeConfig>,
  key: string,
  item: unknown,
  prechecked?: { existing: AgentInvocationSummary | undefined },
): Promise<ReplayChannelItem> {
  const stableId = channelMessageRunId(run.channel, key, run)
  let existing: AgentInvocationSummary | undefined
  if (prechecked) {
    existing = prechecked.existing
  }
  else {
    try {
      existing = !run.force ? await run.invocations?.getSummary(await agentInvocationId(stableId, run.agentName)) : undefined
    }
    catch (error) {
      return { error: agentErrorMessage(error), id: stableId, key, status: "failed" }
    }
  }
  const retryPending = run.retryFailure && existing?.status === "failed" && existing.retryPending === true
  if (isSkippableExistingInvocation(existing, run.retryFailure)) {
    return { id: stableId, invocationStatus: existing.status, key, reason: "existing", status: "skipped" }
  }
  const id = run.force ? `${stableId}:${crypto.randomUUID()}` : stableId
  let reservation: AgentInvocationJournal<TRuntimeConfig> | undefined
  let waitingRetry: AgentInvocationJournal<TRuntimeConfig> | undefined
  try {
    const seededOrigin = run.runtime.run?.origin ?? run.defaultOrigin
    const itemRuntime = { ...run.runtime, ...(run.invocations ? { [exclusiveAgentInvocation]: true } : {}), ...(run.retryFailure ? { [channelItemRetryFailure]: run.retryFailure } : {}), memo: createMemo(), run: { ...run.runtime.run, channelId: run.channel, ...(seededOrigin !== undefined ? { origin: seededOrigin } : {}), runId: id, annotations: {
      ...run.runtime.run?.annotations,
      ...(run.gmailRetries !== undefined ? { [gmailRetriesAnnotation]: run.gmailRetries } : {}),
      "vitehub.channel.key": key,
      ...(run.label !== undefined ? { triggeredBy: run.label } : {}),
    } } }
    if (!run.force && run.invocations) reservation = await reserveAgentChannelItem(run.agent, itemRuntime)
    // SAFETY: Execution context normalization supplies the resolved runtime configuration.
    const triggerContext = createExecutionContext(itemRuntime) as ResolvedAgentRuntimeContext<TRuntimeConfig>
    const resolved = await resolveAgentTriggerInvocation(run.agent, triggerContext, run.triggerId, item, { verifyWebhook: run.verifyWebhook })
    if (!isResolvedAgentTriggerHandledInvocation(resolved) && resolved.agent && resolved.agent !== run.agent) {
      throw agentDiagnostics.AGENT_REPLAY_TASK_OTHER_AGENT({ task: resolved.task })
    }
    const replayInvocation = isResolvedAgentTriggerHandledInvocation(resolved)
      ? resolved
      : { ...resolved, run: { ...resolved.run, runId: id } }
    const invocation = await prepareAgentTriggerInvocation(replayInvocation, run.agentName)
    if (isResolvedAgentTriggerHandledInvocation(invocation)) { await reservation?.finish("completed"); return { id, key, reason: "handled", status: "skipped" } }
    const runMetadata = { ...itemRuntime.run, ...invocation.run, runId: id, annotations: {
      ...(invocation.run ?? itemRuntime.run)?.annotations,
      "vitehub.channel.key": key,
      ...(run.label !== undefined ? { triggeredBy: run.label } : {}),
    } }
    const metadataUnchanged = reservation?.createdNew === true
      && runMetadata.channelId === itemRuntime.run.channelId
      && runMetadata.origin === itemRuntime.run.origin
      && runMetadata.threadId === itemRuntime.run.threadId
      && sameMetadataAnnotations(runMetadata.annotations, itemRuntime.run.annotations)
    if (reservation && !metadataUnchanged && !await reservation.setRunMetadata({ ...runMetadata, annotations: pendingAgentInvocationAnnotations(runMetadata.annotations) })) {
      throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "persist the claimed Invocation run metadata" })
    }
    const inlineReuse = reservation !== undefined && isInlineChannelItemReservation(run.agent, itemRuntime)
    const token = inlineReuse ? undefined : await reservation?.handoffClaim()
    if (reservation && !inlineReuse && !token) throw agentDiagnostics.AGENT_INVOCATION_STORE_UNCONFIRMED({ step: "transfer the Invocation execution claim" })
    if (run.force && !run.dryRun && run.defaultOrigin === "gmail" && run.invocations) {
      const previous = await run.invocations.getSummary(await agentInvocationId(stableId, run.agentName))
      if (previous && isPendingGmailRetry(previous)) {
        waitingRetry = await reserveAgentChannelItem(run.agent, { ...itemRuntime, run: { ...itemRuntime.run, runId: stableId } })
      }
    }
    const output = await runAgentWithContext(run.agent, {
      ...itemRuntime,
      ...(inlineReuse
        ? { [reservedAgentInvocationJournal]: { invocations: run.agent.invocations, journal: reservation } }
        : token ? { [inheritedAgentInvocationClaim]: token } : {}),
      run: runMetadata,
    }, {
      ...invocation.input,
      ...(run.invoker ? { context: { ...invocation.input.context, invoker: run.invoker } } : {}),
      ...(run.dryRun ? { dryRun: true } : {}),
    })
    if (isWorkflowRun(output)) {
      await waitingRetry?.releaseClaim()
      return { id, key, status: "started" }
    }
    await waitingRetry?.finish("cancelled")
    return { id, key, output, status: "completed" }
  }
  catch (error) {
    await waitingRetry?.releaseClaim()
    await reservation?.releaseClaim()
    if (run.retryFailure?.(error) || (retryPending && !reservation)) throw error
    if (isRuntimeRecord(error) && error.code === "AGENT_INVOCATION_CLAIM_CONFLICT") {
      const conflicting = await run.invocations?.getSummary(await agentInvocationId(id, run.agentName))
      if (run.gmailRetries !== undefined && conflicting && isPendingGmailRetry(conflicting)) throw error
      if (run.retryFailure && conflicting?.status === "failed" && conflicting.retryPending === true) throw error
      if (conflicting && !(conflicting.status === "pending" && conflicting.annotations?.[pendingAgentInvocationAnnotation] === true)) {
        return { id, invocationStatus: conflicting.status, key, reason: "existing", status: "skipped" }
      }
    }
    else if (run.retryFailure && !reservation && prechecked && existing === undefined) {
      const stored = await run.invocations?.getSummary(await agentInvocationId(id, run.agentName)).catch(() => undefined)
      if (stored?.status === "failed" && stored.retryPending === true) throw error
    }
    return { error: agentErrorMessage(error), id, key, status: "failed" }
  }
}

/**
 * Sends past Channel messages from the Channel's `history` Collection through its trigger.
 * Each item starts one Invocation. Items that already have an Invocation are skipped unless `force` is set.
 */
export async function replayChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  channel: string,
  options: ReplayChannelOptions<TRuntimeConfig> = {},
): Promise<ReplayChannelResult> {
  assertReplayOptions(options)
  const resolved = resolveChannelHistory(agent, channel)
  const { history, triggerId } = resolved
  const invocations = agent.invocations
  if (!invocations && !options.force && !options.dryRun) {
    throw agentDiagnostics.AGENT_R0932({ message: `[vitehub] Replaying Channel "${channel}" needs Agent Invocations to skip handled items. Configure invocations or the Console, or pass force.` })
  }
  let query: object
  try {
    query = await history.collection.parseQuery(options.query ?? {})
  }
  catch (error) {
    throw agentDiagnostics.AGENT_R0935({ message: `[vitehub] Invalid Channel "${channel}" history query: ${agentErrorMessage(error)}` })
  }
  let runtime: AgentRuntimeContext<TRuntimeConfig>
  let flushWaitUntil: (() => Promise<void>) | undefined
  if (options.runtime) runtime = options.runtime
  else {
    const created = createRuntimeContext({ runtime: "unknown" })
    runtime = { memo: created.memo, runtime: created.runtime, waitUntil: created.waitUntil }
    flushWaitUntil = () => created.flushWaitUntil()
  }
  await loadAgentHost()
  const agentName = agentInvocationName(agent, runtime)
  const connectionHistory = gmailConnectionHistory.get(history.collection)
  const identity = connectionHistory && agentDefinitionEnvIdentity(agent, runtime.agentIdentity)
  const defaults = {
    ...agentHostCapabilities(),
    ...(identity ? channelsConsoleHost()?.options(identity.name, runtime.cloudflare?.env).capabilities : undefined),
  }
  const overrides = Object.fromEntries(Object.entries(runtime.capabilities ?? {}).filter(([name, value]) => value === false || !Object.hasOwn(defaults, name) || defaults[name] !== value))
  const capabilities = { ...defaults, ...runtime.capabilities }
  const replayRuntime = { ...runtime, capabilities, [replayCapabilitiesKey]: { source: identity ? "gmail" : "host", overrides } as const }
  const collection = connectionHistory && identity
    ? connectionHistory({ ...runtime, capabilities, [agentEnvIdentity]: identity })
    : history.collection
  const result: ReplayChannelResult = { failed: 0, items: [], nextCursor: options.cursor ?? null, processed: 0, skipped: 0 }
  let cursor = options.cursor
  let remaining = options.limit ?? Number.POSITIVE_INFINITY
  const seenCursors = new Set<string>(cursor ? [cursor] : [])

  const replay = { invoker: options.invoker, agent, agentName, channel, ...(resolved.defaultOrigin ? { defaultOrigin: resolved.defaultOrigin } : {}), dryRun: options.dryRun, force: options.force, label: options.label, verifyWebhook: false as const, invocations, runtime: replayRuntime, triggerId }
  const gmailIdPager = !options.force && invocations ? gmailHistoryIdPages.get(collection) : undefined
  const recordReplayed = (replayed: ReplayChannelItem) => {
    result.items.push(replayed)
    if (replayed.status === "failed") result.failed += 1
    else if (replayed.status === "skipped") result.skipped += 1
    else result.processed += 1
    remaining -= 1
  }

  try {
    while (remaining > 0 && !options.signal?.aborted) {
      if (gmailIdPager) {
        let idPage: Awaited<ReturnType<typeof gmailIdPager.pageIds>>
        try {
          idPage = await gmailIdPager.pageIds({
            ...(cursor ? { cursor } : {}),
            ...(Number.isFinite(remaining) ? { limit: remaining } : {}),
            query,
            ...(options.signal ? { signal: options.signal } : {}),
          })
        }
        catch (error) {
          if (cursor && isRuntimeRecord(error) && (error.name === "CollectionCursorError" || error.code === "AGENT_R0936")) {
            throw agentDiagnostics.AGENT_R0936({ message: `[vitehub] Invalid Channel "${channel}" history cursor.` })
          }
          throw error
        }
        result.nextCursor = idPage.nextCursor
        const itemKeys = idPage.ids.map(id => assertItemKey(id, channel, "history key()"))
        if (idPage.nextCursor && seenCursors.has(idPage.nextCursor)) {
          throw agentDiagnostics.AGENT_R0936({ message: `[vitehub] Channel "${channel}" history returned a repeated pagination cursor.` })
        }
        if (idPage.nextCursor) seenCursors.add(idPage.nextCursor)
        const pageIds = itemKeys.slice(0, Number.isFinite(remaining) ? remaining : undefined)
        const prechecked = await precheckChannelKeys(replay, pageIds)
        const slots: (ReplayChannelItem | undefined)[] = Array.from({ length: pageIds.length })
        const toFetch: { existing: AgentInvocationSummary | undefined, id: string, index: number }[] = []
        for (const [index, id] of pageIds.entries()) {
          const stableId = channelMessageRunId(channel, id, replay)
          const { error, existing } = prechecked.get(id) ?? {}
          if (error !== undefined) {
            slots[index] = { error, id: stableId, key: id, status: "failed" }
            continue
          }
          if (isSkippableExistingInvocation(existing)) {
            slots[index] = { id: stableId, invocationStatus: existing.status, key: id, reason: "existing", status: "skipped" }
          }
          else {
            toFetch.push({ existing, id, index })
          }
        }
        if (toFetch.length) {
          const fetched = await idPage.fetchMessages(toFetch.map(entry => entry.id))
          const byId = new Map(fetched.map(message => [message.id, message]))
          const toRun = toFetch.flatMap((entry) => {
            const message = byId.get(entry.id)
            return message ? [{ entry, message }] : []
          })
          const ran = await mapInBatches(toRun, async ({ entry, message }) => ({
            index: entry.index,
            replayed: await runChannelItem(replay, entry.id, message, { existing: entry.existing }),
          }))
          for (const { index, replayed } of ran) slots[index] = replayed
        }
        for (const replayed of slots) {
          if (replayed) recordReplayed(replayed)
        }
        if (!idPage.nextCursor) break
        cursor = idPage.nextCursor
        continue
      }
      let page: Awaited<ReturnType<AgentChannelHistory["collection"]["page"]>>
      try {
        page = await collection.page({
          ...(cursor ? { cursor } : {}),
          ...(Number.isFinite(remaining) ? { limit: remaining } : {}),
          query,
          ...(options.signal ? { signal: options.signal } : {}),
        })
      }
      catch (error) {
        if (cursor && isRuntimeRecord(error) && (error.name === "CollectionCursorError" || error.code === "AGENT_R0936")) {
          throw agentDiagnostics.AGENT_R0936({ message: `[vitehub] Invalid Channel "${channel}" history cursor.` })
        }
        throw error
      }
      result.nextCursor = page.nextCursor
      const itemKeys = page.items.map(item => assertItemKey(history.key(item), channel, "history key()"))
      if (page.nextCursor && page.items.length && seenCursors.has(page.nextCursor)) {
        throw agentDiagnostics.AGENT_R0936({ message: `[vitehub] Channel "${channel}" history returned a repeated pagination cursor.` })
      }
      if (page.nextCursor) seenCursors.add(page.nextCursor)
      const pageItems = page.items.slice(0, Number.isFinite(remaining) ? remaining : undefined)
      const pageKeys = itemKeys.slice(0, pageItems.length)
      const prechecked = pageKeys.length > 1 ? await precheckChannelKeys(replay, pageKeys) : undefined
      const seenPageKeys = new Set<string>()
      const replayedItems = await mapInBatches(pageItems, async (item, index) => {
        const key = pageKeys[index]!
        const check = prechecked?.get(key)
        if (check?.error !== undefined) return { error: check.error, id: channelMessageRunId(channel, key, replay), key, status: "failed" } as const
        const firstSeen = !seenPageKeys.has(key)
        seenPageKeys.add(key)
        const existing = check?.existing
        const hint = check && (firstSeen || isSkippableExistingInvocation(existing))
          ? { existing }
          : undefined
        return await runChannelItem(replay, key, item, hint)
      })
      for (const replayed of replayedItems) recordReplayed(replayed)
      if (!page.nextCursor || !page.items.length) break
      cursor = page.nextCursor
    }
    const handled = result.items.filter(item => item.status === "completed" || item.status === "started" || item.status === "queued" || item.reason === "handled"
      || (item.reason === "existing" && item.invocationStatus === "completed"))
    if (!options.dryRun) await clearSkippedChannelItems(resolved, agentName, channel, runtime, handled.map(item => item.key))
    return result
  }
  finally {
    await flushWaitUntil?.()
  }
}

/**
 * Runs items through a trigger of the same Channel, one Invocation per item.
 * `AgentChannelTriggerContext.dispatch()` calls it for a webhook that carries several messages.
 * Items get the same Invocation IDs as a replay, so an item that already has an Invocation is skipped.
 */
export async function dispatchChannelItems<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  runtime: AgentRuntimeContext<TRuntimeConfig>,
  channel: string,
  items: readonly AgentChannelDispatchItem[],
  options: AgentChannelDispatchOptions & { prechecked?: boolean, gmailRetries?: number },
): Promise<ReplayChannelResult> {
  const definition = agentChannelOptions(agent)[channel]
  if (!definition?.triggers || !Object.hasOwn(definition.triggers, options.trigger)) {
    throw agentDiagnostics.AGENT_DISPATCH_TRIGGER_UNKNOWN({ channel, trigger: options.trigger })
  }
  const base: AgentRuntimeContext<TRuntimeConfig> = {
    ...(runtime.agentIdentity ? { agentIdentity: runtime.agentIdentity } : {}),
    ...(runtime.capabilities ? { capabilities: runtime.capabilities } : {}),
    ...(runtime.cloudflare ? { cloudflare: runtime.cloudflare } : {}),
    ...(runtime.runtimeConfig ? { runtimeConfig: runtime.runtimeConfig } : {}),
    ...(runtime.vercel ? { vercel: runtime.vercel } : {}),
    memo: createMemo(),
    runtime: runtime.runtime,
    waitUntil: runtime.waitUntil,
  }
  const journalName = readWorkflowJournalName(runtime, agent)
  if (journalName) setWorkflowJournalName(base, agent, journalName)
  const defaultOrigin = gmailChannelDefaultOrigin(definition, options.trigger)
  const run = {
    agent,
    agentName: agentInvocationName(agent, base),
    channel,
    ...(defaultOrigin ? { defaultOrigin } : {}),
    dryRun: options.dryRun,
    gmailRetries: defaultOrigin === "gmail" ? options.gmailRetries : undefined,
    invocations: agent.invocations,
    ...(definition.history && gmailConnectionHistory.has(definition.history.collection) ? { retryFailure: isGmailConnectionError } : {}),
    runtime: base,
    triggerId: `${channel}.${options.trigger}`,
  }
  const result: ReplayChannelResult = { failed: 0, items: [], nextCursor: null, processed: 0, skipped: 0 }
  const keys = items.map(item => assertItemKey(item.key, channel, "dispatch key"))
  const prechecked = options.prechecked
    ? undefined
    : keys.length > 1 ? await precheckChannelKeys(run, keys) : undefined
  const seenKeys = new Set<string>()
  const replayedItems = await mapInBatches(items, async (item, index) => {
    const key = keys[index]!
    const firstSeen = !seenKeys.has(key)
    seenKeys.add(key)
    if (options.prechecked && firstSeen) {
      return await runChannelItem(run, key, item.input, { existing: undefined })
    }
    const check = prechecked?.get(key)
    if (check?.error !== undefined) return { error: check.error, id: channelMessageRunId(channel, key, run), key, status: "failed" } as const
    const existing = check?.existing
    const hint = check && (firstSeen || isSkippableExistingInvocation(existing, run.retryFailure))
      ? { existing }
      : undefined
    return await runChannelItem(run, key, item.input, hint)
  })
  for (const replayed of replayedItems) {
    result.items.push(replayed)
    if (replayed.status === "failed") result.failed += 1
    else if (replayed.status === "skipped") result.skipped += 1
    else result.processed += 1
  }
  return result
}

export interface ChannelReplayRequestOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /** Invoker supplied by a verified host entry point. */
  invoker?: AgentInvoker
  /** Upper bound for `limit` in one request. Keeps one request within host time limits. */
  maxLimit?: number
  runtime?: AgentRuntimeContext<TRuntimeConfig>
  signal?: AbortSignal
}

const replayRequestKeys = new Set(["channel", "cursor", "describe", "dryRun", "force", "label", "limit", "query"])
const replayErrorStatus: Record<string, number> = {
  AGENT_CHANNEL_HISTORY_MISSING: 404,
  AGENT_CHANNEL_NOT_FOUND: 404,
  AGENT_DISPATCH_TRIGGER_UNKNOWN: 404,
  AGENT_R0932: 409,
  AGENT_R0934: 400,
  AGENT_R0935: 400,
  AGENT_R0936: 400,
}

function replayJson(value: unknown, status = 200): Response {
  return Response.json(value, { headers: { "cache-control": "no-store" }, status })
}

function isHistoryQuery(value: unknown): value is AgentChannelHistoryQuery {
  return isRuntimeRecord(value) && Object.values(value).every(entry => entry === undefined
    || typeof entry === "string"
    || (Array.isArray(entry) && entry.every(item => typeof item === "string")))
}

/**
 * Handles one authenticated replay request from `vitehub channels replay`.
 * The host owns authentication. `{ describe: true }` returns the history query schema instead of replaying.
 */
export async function handleChannelReplayRequest<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  body: unknown,
  options: ChannelReplayRequestOptions<TRuntimeConfig> = {},
): Promise<Response> {
  if (!isRuntimeRecord(body)) return replayJson({ message: "Channel replay request must be an object." }, 400)
  const unsupported = Object.keys(body).find(key => !replayRequestKeys.has(key))
  if (unsupported) return replayJson({ message: `Unsupported Channel replay field: ${unsupported}.` }, 400)
  const { channel, cursor, describe, dryRun, force, label, limit, query } = body
  if (typeof channel !== "string" || !channel) return replayJson({ message: "Channel replay requires a Channel name." }, 400)
  if ([describe, dryRun, force].some(value => value !== undefined && typeof value !== "boolean")) {
    return replayJson({ message: "describe, dryRun, and force must be booleans." }, 400)
  }
  if (cursor !== undefined && typeof cursor !== "string") return replayJson({ message: "cursor must be a string." }, 400)
  if (label !== undefined && (typeof label !== "string" || !label.trim() || label.length > 512)) return replayJson({ message: "label must be a non-empty string of at most 512 characters." }, 400)
  if (limit !== undefined && typeof limit !== "number") return replayJson({ message: "limit must be a number." }, 400)
  if (query !== undefined && !isHistoryQuery(query)) return replayJson({ message: "query values must be strings or string arrays." }, 400)
  const maxLimit = options.maxLimit ?? Number.POSITIVE_INFINITY
  try {
    if (describe === true) return replayJson(describeChannelHistory(agent, channel))
    const result = await replayChannel(agent, channel, {
      ...(cursor ? { cursor } : {}),
      ...(dryRun === true ? { dryRun: true } : {}),
      ...(force === true ? { force: true } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(limit !== undefined || Number.isFinite(maxLimit) ? { limit: Math.min(limit ?? maxLimit, maxLimit) } : {}),
      ...(query ? { query } : {}),
      ...(options.invoker ? { invoker: options.invoker } : {}),
      ...(options.runtime ? { runtime: options.runtime } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    })
    return replayJson({ ...result, items: result.items.map(({ output: _output, ...item }) => item) })
  }
  catch (error) {
    const code = isRuntimeRecord(error) && typeof error.code === "string" ? error.code : undefined
    const status = code ? replayErrorStatus[code] : undefined
    if (status) return replayJson({ code, message: agentErrorMessage(error) }, status)
    console.error(error)
    return replayJson({ message: "Channel replay failed." }, 500)
  }
}
