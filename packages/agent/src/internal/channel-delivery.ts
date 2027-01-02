import { mapWithLimit } from "@vite-hub/internal/concurrency"
import type { StateAdapter } from "chat"

import type {
  AgentChannelDelivery,
  AgentChannelDeliveryEvent,
  AgentChannelDeliveryEventInput,
  AgentChannelDeliveryInspection,
  AgentChannelDeliveryStatus,
  AgentRunInput,
  AgentRuntimeContext,
  AgentWaitUntil,
} from "../types.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"

export { agentChannelDeliveryOwnershipVerifier, withAgentChannelDeliveryOwnershipVerifier } from "./channel-delivery-ownership.ts"

const retentionMs = 30 * 24 * 60 * 60 * 1000
const maximumEvents = 256
const maximumDeliveries = 10_000
const indexTrimIntervalMs = 60_000
const journalLockRenewMs = 10_000
const deleteTrimConcurrency = 8
const readDeliveriesConcurrency = 8
const indexKey = "deliveries:index"
const indexTrimLeaseKey = "deliveries:index:trim"
const activeDeliveries = new Map<string, AgentChannelDeliveryTracker>()
const localDeliveryQueues = new WeakMap<StateAdapter, Map<string, Promise<void>>>()
let workflowResolver: AgentChannelDeliveryWorkflowResolver | undefined
let workflowOwnershipResolver: AgentChannelDeliveryWorkflowOwnershipResolver | undefined

interface StoredAgentChannelDelivery extends AgentChannelDelivery {
  journalReadmittedTrimToken?: string
  journalRetrySignaled?: boolean
  journalStatus?: AgentChannelDeliveryStatus
}

interface DeliveryTrimBatch {
  deliveryIds: string[]
  trimLeaseExpiresAt: number
  trimToken: string
}

export interface OpenAgentChannelDeliveryOptions {
  waitUntil?: AgentWaitUntil
}

const agentChannelDeliveryTrackerKey: symbol = Symbol.for("vitehub.agent.channel-delivery")
export const agentChannelDeliveryWorkflowContextKey = "vitehub.channelDelivery"

export function isAgentChannelDeliveryWorkflowBinding(value: unknown): value is AgentChannelDeliveryWorkflowBinding {
  return Boolean(
    value &&
    typeof value === "object" && value !== null &&
    // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
    (typeof (value as AgentChannelDeliveryWorkflowBinding).channelId === "string" || (value as AgentChannelDeliveryWorkflowBinding).channelId === undefined) &&
    typeof (value as AgentChannelDeliveryWorkflowBinding).deliveryId === "string" &&
    typeof (value as AgentChannelDeliveryWorkflowBinding).provider === "string" &&
    (typeof (value as AgentChannelDeliveryWorkflowBinding).stateScope === "string" || (value as AgentChannelDeliveryWorkflowBinding).stateScope === undefined) &&
    ((value as AgentChannelDeliveryWorkflowBinding).state === "chat" || (value as AgentChannelDeliveryWorkflowBinding).state === "webhook"),
  )
}

export interface AgentChannelDeliveryWorkflowBinding {
  channelId?: string
  deliveryId: string
  provider: string
  state: "chat" | "webhook"
  /** The webhook registration's `stateScope`, so the Workflow resolves the same webhook State scope. */
  stateScope?: string
  steer?: {
    claimId: string
    deliveryIds?: string[]
    lock: { expiresAt: number; threadId: string; token: string }
    queue: string
    pendingQueue: string
    ttlMs: number
  }
}

export interface AgentChannelDeliveryTracker {
  claimed: boolean
  delivery: AgentChannelDelivery
  duplicate: boolean
  event(input: AgentChannelDeliveryEventInput): Promise<AgentChannelDeliveryEvent>
  getMarker?(name: string): Promise<string | null>
  setMarker?(name: string, value: string): Promise<void>
}

type AgentChannelDeliveryWorkflowResolver = (
  agent: unknown,
  context: AgentRuntimeContext,
  binding: AgentChannelDeliveryWorkflowBinding,
) => Promise<AgentChannelDeliveryTracker | undefined>

type AgentChannelDeliveryWorkflowOwnershipResolver = (
  agent: unknown,
  context: AgentRuntimeContext,
  binding: AgentChannelDeliveryWorkflowBinding,
  options?: AgentChannelDeliveryWorkflowOwnershipOptions,
) => Promise<AgentChannelDeliveryWorkflowOwnership | undefined>

export interface AgentChannelDeliveryWorkflowOwnershipOptions {
  /** The Workflow run that owned the turn ended, so its execution lock has no holder left. */
  ownerEnded?: boolean
}

export interface AgentChannelDeliveryWorkflowOwnership {
  abortSignal?: AbortSignal
  checkpoint?(status: "completed" | "failed"): Promise<void>
  handedOff?: boolean
  releaseExecutionCustody?(): Promise<void>
  restoreInput?<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>): AgentRunInput<CALL_OPTIONS>
  retrySettlementFailures?: boolean
  settlementError?: string
  settlementStatus?: "completed" | "failed"
  verify?(): Promise<void>
  settle(status: "completed" | "failed"): Promise<void>
}

function deliveryRecordKey(deliveryId: string): string {
  return `deliveries:${deliveryId}`
}

function deliveryEventsKey(deliveryId: string): string {
  return `deliveries:${deliveryId}:events`
}

function messageKey(provider: string, threadId: string, messageId: string): string {
  return `deliveries:message:${encodeURIComponent(`${provider}:${threadId}:${messageId}`)}`
}

function payloadKey(provider: string, fingerprint: string): string {
  return `deliveries:payload:${encodeURIComponent(`${provider}:${fingerprint}`)}`
}

function sourceKey(delivery: Pick<AgentChannelDelivery, "channelId" | "provider" | "scope" | "sourceId">): string {
  return `deliveries:source:${encodeURIComponent(`${delivery.provider}:${delivery.channelId || ""}:${delivery.scope}:${delivery.sourceId}`)}`
}

function token(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function agentChannelDeliverySourceValue(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : typeof value === "number" || typeof value === "bigint" ? String(value) : undefined
}

export function agentChannelDeliverySourceId(provider: string, payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return
  const record = payload as Record<string, unknown>
  const activity =
    record.activity && typeof record.activity === "object" && !Array.isArray(record.activity) ? (record.activity as Record<string, unknown>) : undefined
  const event = record.event && typeof record.event === "object" && !Array.isArray(record.event) ? (record.event as Record<string, unknown>) : undefined
  if (provider === "teams" && record.type === "messageUpdate") {
    const id = agentChannelDeliverySourceValue(record.id)
    const timestamp = agentChannelDeliverySourceValue(record.timestamp)
    return id && timestamp ? `${id}:update:${timestamp}` : undefined
  }
  return (
    agentChannelDeliverySourceValue(record.event_id) ||
    agentChannelDeliverySourceValue(record.update_id) ||
    (provider === "teams" || provider === "discord" ? agentChannelDeliverySourceValue(record.id) : undefined) ||
    agentChannelDeliverySourceValue(activity?.id) ||
    agentChannelDeliverySourceValue(event?.id)
  )
}

export function agentChannelDeliveryMessageIdentity(provider: string, payload: unknown): { messageId: string; threadId: string } | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return
  const record = payload as Record<string, unknown>
  if (provider === "telegram") {
    const message =
      record.message && typeof record.message === "object" && !Array.isArray(record.message) ? (record.message as Record<string, unknown>) : undefined
    const chat = message?.chat && typeof message.chat === "object" && message.chat !== null && !Array.isArray(message.chat) ? (message.chat as Record<string, unknown>) : undefined
    const messageId = agentChannelDeliverySourceValue(message?.message_id)
    const chatId = agentChannelDeliverySourceValue(chat?.id)
    if (messageId && chatId) return { messageId, threadId: `telegram:${chatId}` }
  }
}

const englishHostKeyOrder = new Intl.Collator("en-US")

function comparePayloadKeys(left: string, right: string): number {
  return englishHostKeyOrder.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0)
}

function stablePayload(value: unknown): string {
  if (!value || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(entry => stablePayload(entry)).join(",")}]`
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => comparePayloadKeys(left, right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stablePayload(entry)}`)
    .join(",")}}`
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

export async function agentChannelDeliveryPayloadFingerprint(payload: unknown): Promise<string | undefined> {
  if (payload === undefined) return
  return await sha256Hex(stablePayload(payload))
}

export async function agentChannelDeliveryPayloadFingerprints(payload: unknown): Promise<string[]> {
  const fingerprint = await agentChannelDeliveryPayloadFingerprint(payload)
  return fingerprint ? [fingerprint] : []
}

function log(event: AgentChannelDeliveryEvent, delivery: AgentChannelDelivery): void {
  console.info(
    JSON.stringify({
      scope: "vitehub.channel.delivery",
      agentName: delivery.agentName,
      channelId: delivery.channelId,
      deliveryScope: delivery.scope,
      provider: delivery.provider,
      sourceId: delivery.sourceId,
      ...event,
    }),
  )
}

async function touchDeliveryIndex(
  state: StateAdapter,
  deliveryId: string,
  renewWhenDue: () => Promise<void>,
  recordReadmission: boolean,
): Promise<{ activeTrimToken?: string; trim?: DeliveryTrimBatch }> {
  const trimToken = token()
  const trimLeaseExpiresAt = Date.now() + indexTrimIntervalMs
  if (!(await state.setIfNotExists(indexTrimLeaseKey, trimToken, indexTrimIntervalMs))) {
    await state.appendToList(indexKey, deliveryId, { ttlMs: retentionMs })
    if (!recordReadmission) return {}
    const activeTrimToken = await state.get<string>(indexTrimLeaseKey)
    return typeof activeTrimToken === "string" ? { activeTrimToken } : {}
  }
  const before = await state.getList<string>(indexKey)
  await renewWhenDue()
  await state.appendToList(indexKey, deliveryId, {
    maxLength: maximumDeliveries,
    ttlMs: retentionMs,
  })
  if (before.length < maximumDeliveries) return {}
  const excess = before.length + 1 - maximumDeliveries
  const kept = new Set<string>(before.slice(excess))
  kept.add(deliveryId)
  const deliveryIds: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < excess; index++) {
    const candidate = before[index]!
    if (!kept.has(candidate) && !seen.has(candidate)) {
      seen.add(candidate)
      deliveryIds.push(candidate)
    }
  }
  return deliveryIds.length ? { trim: { deliveryIds, trimLeaseExpiresAt, trimToken } } : {}
}

async function deleteDeliveryRecord(state: StateAdapter, deliveryId: string, trimToken: string, trimLeaseExpiresAt: number): Promise<void> {
  if (Date.now() >= trimLeaseExpiresAt) return
  const lock = await state.acquireLock(deliveryLockKey(deliveryId), 30_000)
  if (!lock) return
  try {
    const aliases = deliveryAliasesKey(deliveryId)
    const [delivery, aliasKeys] = await Promise.all([
      state.get<StoredAgentChannelDelivery>(deliveryRecordKey(deliveryId)),
      state.getList<string>(aliases),
    ])
    if (delivery?.journalReadmittedTrimToken === trimToken) return
    const source = delivery ? await state.get<StoredAgentChannelDelivery>(sourceKey(delivery)) : null
    if (!(await state.extendLock(lock, 30_000))) return
    const deletes: Promise<unknown>[] = [
      state.delete(deliveryRecordKey(deliveryId)),
      state.delete(aliases),
      state.delete(deliveryEventsKey(deliveryId)),
    ]
    if (delivery && source?.id === deliveryId) deletes.push(state.delete(sourceKey(delivery)))
    for (const key of new Set(aliasKeys)) {
      deletes.push((async () => {
        const aliasLock = await state.acquireLock(deliveryLockKey(key), 30_000)
        if (!aliasLock) return
        try {
          if (await state.get(key) === deliveryId) await state.delete(key)
        } finally {
          await state.releaseLock(aliasLock).catch(() => undefined)
        }
      })())
    }
    await Promise.all(deletes)
  } finally {
    await state.releaseLock(lock).catch(() => undefined)
  }
}

async function deleteDeliveryRecords(state: StateAdapter, batch: DeliveryTrimBatch): Promise<void> {
  const { deliveryIds, trimLeaseExpiresAt, trimToken } = batch
  let cursor = 0
  const workerCount = Math.min(deleteTrimConcurrency, deliveryIds.length)
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (cursor < deliveryIds.length) {
      if (Date.now() >= trimLeaseExpiresAt) return
      const deliveryId = deliveryIds[cursor++]!
      await deleteDeliveryRecord(state, deliveryId, trimToken, trimLeaseExpiresAt)
    }
  }))
}

function advanceDeliveryStatus(
  current: AgentChannelDeliveryStatus,
  retrySignaled: boolean,
  event: Pick<AgentChannelDeliveryEvent, "type">,
): { retrySignaled: boolean; status: AgentChannelDeliveryStatus } {
  if (event.type === "duplicate") return { retrySignaled: true, status: current }
  if (current === "completed" || current === "failed" || current === "rejected") {
    const retryStarts =
      event.type === "retrying" ||
      (retrySignaled && event.type === "accepted") ||
      (event.type === "invocation.started" && (retrySignaled || current === "failed"))
    if (!retryStarts) return { retrySignaled, status: current }
    retrySignaled = false
  }
  if (event.type === "invocation.started") return { retrySignaled, status: "running" }
  if (event.type === "superseded") return { retrySignaled, status: "completed" }
  if (event.type === "received") return { retrySignaled, status: "received" }
  if (event.type === "acknowledged") return { retrySignaled, status: current === "received" ? "acknowledged" : current }
  if (
    event.type === "accepted" ||
    event.type === "completed" ||
    event.type === "failed" ||
    event.type === "queued" ||
    event.type === "rejected" ||
    event.type === "retrying"
  ) {
    return { retrySignaled, status: event.type }
  }
  return { retrySignaled, status: current }
}

function publicDelivery(delivery: StoredAgentChannelDelivery): AgentChannelDelivery {
  const {
    journalReadmittedTrimToken: _journalReadmittedTrimToken,
    journalRetrySignaled: _journalRetrySignaled,
    journalStatus: _journalStatus,
    ...value
  } = delivery
  return value
}

function deliveryLockKey(deliveryId: string): string {
  return `deliveries:${deliveryId}:journal-lock`
}

function reduceDeliveryStatus(
  events: AgentChannelDeliveryEvent[],
  initial: { retrySignaled: boolean; status: AgentChannelDeliveryStatus } = {
    retrySignaled: false,
    status: "received",
  },
): { retrySignaled: boolean; status: AgentChannelDeliveryStatus } {
  return events.reduce<{ retrySignaled: boolean; status: AgentChannelDeliveryStatus }>(
    (current, event) => advanceDeliveryStatus(current.status, current.retrySignaled, event),
    initial,
  )
}

async function withLocalDeliveryQueue<T>(state: StateAdapter, key: string, run: () => Promise<T>): Promise<T> {
  let queues = localDeliveryQueues.get(state)
  if (!queues) {
    queues = new Map()
    localDeliveryQueues.set(state, queues)
  }
  const previous = queues.get(key)
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  queues.set(key, current)
  try {
    if (previous) await previous
    return await run()
  } finally {
    if (queues.get(key) === current) queues.delete(key)
    release()
  }
}

async function acquireDeliveryLock(state: StateAdapter, deliveryId: string) {
  const lockKey = deliveryLockKey(deliveryId)
  for (let attempt = 0; attempt < 500; attempt++) {
    const lock = await state.acquireLock(lockKey, 30_000)
    if (lock) return lock
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw agentDiagnostics.AGENT_R0519({ message: "Timed out waiting for the Agent Channel delivery journal lock." })
}

async function appendEvent(
  state: StateAdapter,
  delivery: StoredAgentChannelDelivery,
  input: AgentChannelDeliveryEventInput,
  waitUntil?: AgentWaitUntil,
  isNew = false,
): Promise<AgentChannelDeliveryEvent> {
  const terminal = input.type === "completed" || input.type === "failed" || input.type === "rejected"
  let event: AgentChannelDeliveryEvent = {
    ...input,
    ...(input.error ? { error: input.error.slice(0, 2_000) } : {}),
    at: new Date().toISOString(),
    deliveryId: delivery.id,
    id: token(),
  }
  try {
    const trimmed = await withLocalDeliveryQueue(state, delivery.id, async () => {
      const lock = await acquireDeliveryLock(state, delivery.id)
      let batch: DeliveryTrimBatch | undefined
      let ownershipLost = false
      let heldSince = Date.now()
      const renewal = setInterval(() => {
        const asked = Date.now()
        void state
          .extendLock(lock, 30_000)
          .then((extended) => {
            if (extended) heldSince = asked
            else ownershipLost = true
          })
          .catch(() => {
            ownershipLost = true
          })
      }, journalLockRenewMs)
      const renewWhenDue = async () => {
        if (!ownershipLost && Date.now() - heldSince < journalLockRenewMs) return
        const asked = Date.now()
        if (ownershipLost || !(await state.extendLock(lock, 30_000))) {
          ownershipLost = true
          throw agentDiagnostics.AGENT_R0520({ message: "Lost ownership of the Agent Channel delivery journal lock." })
        }
        heldSince = asked
      }
      try {
        await renewWhenDue()
        if (isNew && event.type === "received") {
          await Promise.all([
            state.appendToList(deliveryEventsKey(delivery.id), event, {
              maxLength: maximumEvents,
              ttlMs: retentionMs,
            }),
            state.setIfNotExists(deliveryRecordKey(delivery.id), delivery, retentionMs),
          ])
          await renewWhenDue()
          batch = (await touchDeliveryIndex(state, delivery.id, renewWhenDue, false)).trim
        } else {
          const [fetched, events] = await Promise.all([
            state.get<StoredAgentChannelDelivery>(deliveryRecordKey(delivery.id)),
            state.getList<AgentChannelDeliveryEvent>(deliveryEventsKey(delivery.id)),
          ])
          const current = fetched || delivery
          const journal = current.journalStatus ? { retrySignaled: current.journalRetrySignaled || false, status: current.journalStatus } : undefined
          const reduced = reduceDeliveryStatus(events, journal)
          const persistedTerminal =
            terminal && !reduced.retrySignaled && reduced.status === input.type ? events.findLast((entry) => entry.type === input.type) : undefined
          if (persistedTerminal) event = persistedTerminal
          const trimmedCount = persistedTerminal ? 0 : Math.max(0, events.length + 1 - maximumEvents)
          const base = reduceDeliveryStatus(events.slice(0, trimmedCount), journal)
          const stored: StoredAgentChannelDelivery = {
            ...current,
            journalRetrySignaled: base.retrySignaled,
            journalStatus: base.status,
          }
          await renewWhenDue()
          if (!persistedTerminal) {
            await state.appendToList(deliveryEventsKey(delivery.id), event, {
              maxLength: maximumEvents,
              ttlMs: retentionMs,
            })
          }
          if (event.type === "received" || event.type === "duplicate") {
            await renewWhenDue()
            const touched = await touchDeliveryIndex(state, delivery.id, renewWhenDue, event.type === "duplicate")
            batch = touched.trim
            if (touched.activeTrimToken) stored.journalReadmittedTrimToken = touched.activeTrimToken
          }
          await renewWhenDue()
          await Promise.all([
            state.set(sourceKey(stored), stored, retentionMs),
            state.set(deliveryRecordKey(stored.id), stored, retentionMs),
          ])
        }
      } finally {
        clearInterval(renewal)
        try {
          await state.releaseLock(lock)
        } catch (error) {
          console.error(
            JSON.stringify({
              scope: "vitehub.channel.delivery",
              event: "journal.lock-release.failed",
              deliveryId: delivery.id,
              provider: delivery.provider,
              sourceId: delivery.sourceId,
              error: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
            }),
          )
        }
      }
      return batch
    })
    if (trimmed) {
      if (waitUntil) {
        waitUntil(
          deleteDeliveryRecords(state, trimmed).catch((error) => {
            console.error(
              JSON.stringify({
                scope: "vitehub.channel.delivery",
                event: "journal.trim-cleanup.failed",
                deliveryId: delivery.id,
                provider: delivery.provider,
                sourceId: delivery.sourceId,
                count: trimmed.deliveryIds.length,
                error: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
              }),
            )
          }),
        )
      } else {
        await deleteDeliveryRecords(state, trimmed)
      }
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        scope: "vitehub.channel.delivery",
        event: "journal.failed",
        attemptedEvent: event.type,
        attemptedError: event.error,
        deliveryId: delivery.id,
        provider: delivery.provider,
        sourceId: delivery.sourceId,
        error: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
      }),
    )
    throw error
  } finally {
    if (terminal) activeDeliveries.delete(delivery.id)
  }
  log(event, delivery)
  return event
}

function tracker(
  state: StateAdapter,
  stored: StoredAgentChannelDelivery,
  duplicate: boolean,
  waitUntil?: AgentWaitUntil,
): AgentChannelDeliveryTracker {
  const delivery = publicDelivery(stored)
  const markerKey = (name: string) => `deliveries:${delivery.id}:marker:${name}`
  const value: AgentChannelDeliveryTracker = {
    claimed: false,
    delivery,
    duplicate,
    event: async (input) => await appendEvent(state, stored, input, waitUntil),
    getMarker: async (name) => await state.get<string>(markerKey(name)),
    setMarker: async (name, markerValue) => await state.set(markerKey(name), markerValue, retentionMs),
  }
  if (!duplicate) activeDeliveries.set(delivery.id, value)
  return value
}

export function activeAgentChannelDelivery(deliveryId: string): AgentChannelDeliveryTracker | undefined {
  return activeDeliveries.get(deliveryId)
}

export function detachAgentChannelDelivery(delivery: AgentChannelDeliveryTracker): void {
  if (activeDeliveries.get(delivery.delivery.id) === delivery) activeDeliveries.delete(delivery.delivery.id)
}

export function setAgentChannelDeliveryWorkflowResolver(resolver: AgentChannelDeliveryWorkflowResolver): void {
  workflowResolver = resolver
}

export function setAgentChannelDeliveryWorkflowOwnershipResolver(resolver: AgentChannelDeliveryWorkflowOwnershipResolver): void {
  workflowOwnershipResolver = resolver
}

export async function resumeAgentChannelDeliveryWorkflowOwnership(
  agent: unknown,
  context: AgentRuntimeContext,
  binding: AgentChannelDeliveryWorkflowBinding,
  options?: AgentChannelDeliveryWorkflowOwnershipOptions,
): Promise<AgentChannelDeliveryWorkflowOwnership | undefined> {
  return await workflowOwnershipResolver?.(agent, context, binding, options)
}

export async function resumeWorkflowAgentChannelDelivery(
  agent: unknown,
  context: AgentRuntimeContext,
  binding: AgentChannelDeliveryWorkflowBinding,
): Promise<AgentChannelDeliveryTracker | undefined> {
  const persisted = await workflowResolver?.(agent, context, binding)
  return persisted || activeAgentChannelDelivery(binding.deliveryId)
}

export async function openAgentChannelDelivery(
  state: StateAdapter,
  input: Omit<AgentChannelDelivery, "id" | "receivedAt">,
  options?: OpenAgentChannelDeliveryOptions,
): Promise<AgentChannelDeliveryTracker> {
  const candidate: StoredAgentChannelDelivery = {
    ...input,
    id: token(),
    journalRetrySignaled: false,
    journalStatus: "received",
    receivedAt: new Date().toISOString(),
  }
  const created = await state.setIfNotExists(sourceKey(candidate), candidate, retentionMs)
  const delivery = created ? candidate : (await state.get<StoredAgentChannelDelivery>(sourceKey(candidate))) || candidate
  const opened = tracker(state, delivery, !created, options?.waitUntil)
  try {
    await appendEvent(state, delivery, { type: opened.duplicate ? "duplicate" : "received" }, options?.waitUntil, created)
  } catch (error) {
    detachAgentChannelDelivery(opened)
    throw error
  }
  return opened
}

const untrackedWebhook = Symbol.for("vitehub.channel.webhook.untracked")

/**
 * Marks a webhook registration whose deliveries the route does not record, such as Gmail push notifications.
 * They carry no message, and the Channel records the status of the work they start.
 */
export function untrackedChannelWebhook<T extends object>(registration: T): T {
  return Object.assign(registration, { [untrackedWebhook]: true })
}

export function isUntrackedChannelWebhook(registration: object): boolean {
  return untrackedWebhook in registration
}

/** The delivery of an untracked webhook. It writes no State. */
export function untrackedAgentChannelDelivery(input: Omit<AgentChannelDelivery, "id" | "receivedAt">): AgentChannelDeliveryTracker {
  const delivery: AgentChannelDelivery = { ...input, id: token(), receivedAt: new Date().toISOString() }
  return {
    claimed: false,
    delivery,
    duplicate: false,
    event: async eventInput => ({ ...eventInput, at: new Date().toISOString(), deliveryId: delivery.id, id: token() }),
  }
}

export async function resumeAgentChannelDelivery(state: StateAdapter, deliveryId: string): Promise<AgentChannelDeliveryTracker | undefined> {
  const stored = await state.get<StoredAgentChannelDelivery>(deliveryRecordKey(deliveryId))
  return stored ? tracker(state, stored, false) : undefined
}

function deliveryAliasesKey(id: string): string {
  return `deliveries:${id}:aliases`
}

async function bindDeliveryAlias(state: StateAdapter, id: string, key: string): Promise<void> {
  const lock = await acquireDeliveryLock(state, key)
  try {
    await state.appendToList(deliveryAliasesKey(id), key, { ttlMs: retentionMs })
    if (await state.get(deliveryRecordKey(id))) await state.set(key, id, retentionMs)
  } finally {
    await state.releaseLock(lock)
  }
}

export async function bindAgentChannelDeliveryMessage(
  state: StateAdapter,
  delivery: AgentChannelDeliveryTracker,
  provider: string,
  threadId: string,
  messageId: string,
): Promise<void> {
  await bindDeliveryAlias(state, delivery.delivery.id, messageKey(provider, threadId, messageId))
}

export async function resumeAgentChannelDeliveryMessage(
  state: StateAdapter,
  provider: string,
  threadId: string,
  messageId: string,
): Promise<AgentChannelDeliveryTracker | undefined> {
  const deliveryId = await state.get<string>(messageKey(provider, threadId, messageId))
  return deliveryId ? await resumeAgentChannelDelivery(state, deliveryId) : undefined
}

export async function bindAgentChannelDeliveryPayload(
  state: StateAdapter,
  delivery: AgentChannelDeliveryTracker,
  provider: string,
  fingerprints: readonly string[],
): Promise<void> {
  await Promise.all(fingerprints.map(fingerprint => bindDeliveryAlias(state, delivery.delivery.id, payloadKey(provider, fingerprint))))
}

export async function resumeAgentChannelDeliveryPayload(
  state: StateAdapter,
  provider: string,
  fingerprints: readonly string[],
): Promise<AgentChannelDeliveryTracker | undefined> {
  for (const fingerprint of fingerprints) {
    const deliveryId = await state.get<string>(payloadKey(provider, fingerprint))
    if (deliveryId) return await resumeAgentChannelDelivery(state, deliveryId)
  }
}

export function agentChannelDeliveryTracker(context: AgentRuntimeContext): AgentChannelDeliveryTracker | undefined {
  const runtimeContext: unknown = context
  // SAFETY: withAgentChannelDelivery installs this private tracker property on Agent runtime contexts.
  return (runtimeContext as AgentRuntimeContext & { [agentChannelDeliveryTrackerKey]?: AgentChannelDeliveryTracker })[agentChannelDeliveryTrackerKey]
}

export function withAgentChannelDelivery<T extends AgentRuntimeContext>(context: T, deliveryTracker: AgentChannelDeliveryTracker): T {
  return {
    ...context,
    channelDelivery: deliveryTracker.delivery,
    [agentChannelDeliveryTrackerKey]: deliveryTracker,
  }
}

type DeliveryReadState = Pick<StateAdapter, "get" | "getList"> & {
  getMany?(keys: readonly string[]): Promise<unknown[]>
  getLists?(keys: readonly string[]): Promise<unknown[][]>
}

const deliveryReadChunkSize = 100
const deliveryReadScopeChunkMin = 32

export async function readAgentChannelDeliveries(
  state: DeliveryReadState,
  limit = 100,
  scopePrefix?: string,
): Promise<AgentChannelDeliveryInspection[]> {
  const maximum = Math.max(0, Math.ceil(limit))
  if (maximum === 0) return []
  const ids = await state.getList<string>(indexKey)
  const uniqueIds: string[] = []
  const seen = new Set<string>()
  for (let index = ids.length - 1; index >= 0; index--) {
    const id = ids[index]!
    if (seen.has(id)) continue
    seen.add(id)
    uniqueIds.push(id)
  }
  const stored: Array<
    AgentChannelDelivery & {
      events: AgentChannelDeliveryEvent[]
      persistedRetrySignaled?: boolean
      persistedStatus?: AgentChannelDeliveryStatus
    }
  > = []
  let offset = 0
  while (stored.length < maximum && offset < uniqueIds.length) {
    const remaining = maximum - stored.length
    const chunkSize = scopePrefix
      ? Math.min(Math.max(remaining, deliveryReadScopeChunkMin), deliveryReadChunkSize)
      : Math.min(remaining, deliveryReadChunkSize)
    const chunk = uniqueIds.slice(offset, offset + chunkSize)
    offset += chunk.length
    const recordKeys = chunk.map(deliveryRecordKey)
    const rawDeliveries = typeof state.getMany === "function"
      ? await state.getMany(recordKeys)
      : await mapWithLimit(recordKeys, readDeliveriesConcurrency, async key => await state.get<StoredAgentChannelDelivery>(key))
    const matched: Array<{ delivery: StoredAgentChannelDelivery, id: string }> = []
    for (let index = 0; index < chunk.length && stored.length + matched.length < maximum; index++) {
      // SAFETY: Delivery records written under `deliveries:<id>` conform to StoredAgentChannelDelivery.
      const delivery = rawDeliveries[index] as StoredAgentChannelDelivery | null | undefined
      if (!delivery || (scopePrefix && !delivery.scope.startsWith(scopePrefix))) continue
      matched.push({ delivery, id: chunk[index]! })
    }
    if (!matched.length) continue
    const eventKeys = matched.map(({ id }) => deliveryEventsKey(id))
    const rawEvents = typeof state.getLists === "function"
      ? await state.getLists(eventKeys)
      : await mapWithLimit(eventKeys, readDeliveriesConcurrency, async key => await state.getList<AgentChannelDeliveryEvent>(key))
    for (let index = 0; index < matched.length; index++) {
      const { delivery } = matched[index]!
      // SAFETY: Event lists written under `deliveries:<id>:events` contain AgentChannelDeliveryEvent entries.
      const events = (rawEvents[index] ?? []) as AgentChannelDeliveryEvent[]
      stored.push({
        ...publicDelivery(delivery),
        events,
        persistedRetrySignaled: delivery.journalRetrySignaled,
        persistedStatus: delivery.journalStatus,
      })
    }
  }
  return stored.map((delivery) => {
    const { persistedRetrySignaled, persistedStatus, ...inspection } = delivery
    return {
      ...inspection,
      status: reduceDeliveryStatus(delivery.events, persistedStatus ? { retrySignaled: persistedRetrySignaled || false, status: persistedStatus } : undefined)
        .status,
    }
  })
}
