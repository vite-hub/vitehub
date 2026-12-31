/**
 * Typed, durable app events on the outbox of the Default Database. Each listener file of `server/events/` is one
 * consumer, named by its file. A ViteHub package can also register a package listener, such as `@webhooks`, with
 * `registerHubEventListener()`: it needs no file, and it takes events whatever the order of installs. `emit()` saves one
 * outbox message per listener that takes the event, in a reserved namespace, in the caller's transaction or
 * `db.batch()`. After the commit, each message runs its own listener only, and records the result alone, so a failed
 * listener retries with backoff and never runs the others again. A retry never waits for the next emit: `sweep()` runs
 * the due messages, and the build adds a wake when Schedule and Events are both on. A process that stops mid-run leaves the
 * message claimed for five minutes, then the next sweep runs it. The outbox namespace keeps these messages away from
 * the Queue sweep.
 *
 * Retries and replays keep the event ID. A keyed publication writes a unique group marker in the same commit as
 * its deliveries. The marker keeps the key taken until the sweep removes the last delivery. Reads for operators
 * return metadata only, never the event data or the message of an error that a listener threw.
 */
import { hubEventListener, hubEventListenerNames, installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"
import { logFailure } from "@vite-hub/internal/runtime/request-log"

import { claimLeaseMs, markerNamespace, markerTopic } from "./outbox.ts"
import { createEventRelay } from "./event-sources.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"

import type { HubEventEmitOptions, HubEventStageOptions } from "@vite-hub/runtime/internal/hub-events"
import type { HubEventName, HubEvents } from "../events.ts"
import type { EventPublication, EventSources } from "./event-sources.ts"
import type { IdempotencyDatabase } from "./idempotency.ts"
import type { Outbox, OutboxEntry, OutboxMessage, OutboxSettleOptions } from "./outbox.ts"

/** What a listener gets. `id` stays the same for every retry and replay of the event. */
export interface HubEvent<Name extends HubEventName = HubEventName> {
  id: string
  name: Name
  data: HubEvents[Name]
  /** Milliseconds since the epoch. */
  emittedAt: number
  /** The run of this listener for this event: 1 the first time. */
  attempt: number
  /** The file name of the listener, without its extension. */
  listener: string
}

/** The default export of a file in `server/events/`. Make it with `on()`. */
export interface EventListener<Name extends HubEventName = HubEventName> {
  readonly event: Name
  handler(event: HubEvent<Name>): unknown
}

export interface EmitOptions {
  /** The `tx` of a `db.transaction()` callback on the Default Database. The event exists only when it commits. */
  transaction?: object
  /** Two emits of one event name with the same key are one event, while its deliveries are kept. */
  key?: string
}

export interface EmitResult {
  id: string
  /** The listeners that take the event. Empty when none does, and then nothing is saved. */
  listeners: string[]
  /** `true` when an earlier emit with the same key saved this event. */
  duplicate: boolean
}

/**
 * A Drizzle query that `db.batch()` takes. Its `dialect` is `never`, so the type fits Drizzle's `BatchItem` of every
 * dialect: the statement has the dialect of the Default Database.
 */
export interface EventBatchStatement {
  readonly _: { readonly dialect: never, readonly result: unknown }
}

export interface StagedEvent {
  /** Provisional event ID. A duplicate key discards this ID and keeps the original event. */
  id: string
  /** Statements for `db.batch([...])`. Empty when no listener takes the event. */
  statements: EventBatchStatement[]
}

/** One run of one listener for one event, without the event data. */
export interface EventDelivery {
  id: string
  event: string
  name: string
  listener: string
  /** `pending` waits for a run, `sent` is done, and `failed` used all its attempts. */
  state: OutboxEntry["state"]
  attempts: number
  nextAttemptAt: number
  createdAt: number
  sentAt?: number
  lastError?: string
}

export interface EventDeliveryFilter {
  listener?: string
  /** The exact event ID, with its replays. It applies before `limit`. */
  event?: string
  state?: EventDelivery["state"]
  /** Default 100. */
  limit?: number
}

export interface EventSweepResult {
  sent: number
  pending: number
  failed: number
  pruned: number
}

type StoredEvent = EventPublication["event"]

export const eventsNamespace = "vitehub-events"
const sentRetentionMs = 7 * 24 * 60 * 60 * 1000
const failedRetentionMs = 30 * 24 * 60 * 60 * 1000
const pruneIntervalMs = 60_000
const defaultListenerTimeoutMs = 30_000
const listenerName = /^[a-z0-9][a-z0-9-]*$/

const stateKey = Symbol.for("vitehub.database.events")

interface EventsState {
  listeners: Map<string, EventListener>
}

function state(): EventsState {
  // SAFETY: only this module reads and writes `stateKey` on `globalThis`.
  const holder = globalThis as { [stateKey]?: EventsState }
  return holder[stateKey] ??= { listeners: new Map() }
}

/**
 * Makes the listener of a file in `server/events/`. The file name is the identity of the listener: keep it stable,
 * because its deliveries and retries use it.
 *
 * @example
 * // server/events/notify-team.ts
 * export default on("forms.submit", async ({ id, data }) => {
 *   await notifyTeam(data.form, { event: id })
 * })
 */
export function on<Name extends HubEventName>(event: Name, handler: (event: HubEvent<Name>) => unknown): EventListener<Name> {
  return { event, handler }
}

/** Installs the listeners by name, as the build does for `server/events/`. Replaces the listeners installed before. */
export function installEventListeners(listeners: Record<string, EventListener>): void {
  const current = state().listeners
  current.clear()
  for (const [name, listener] of Object.entries(listeners)) {
    if (!listenerName.test(name)) throw databaseErrorDiagnostics.DATABASE_EVENT_LISTENER_NAME_INVALID({ file: name })
    current.set(name, listener)
  }
}

export function listenersOf(name: string): string[] {
  const names = hubEventListenerNames(name)
  for (const [id, listener] of state().listeners) {
    if (listener.event === name) names.push(id)
  }
  return names.sort()
}

function newEvent(name: string, data: unknown, key: string | undefined): StoredEvent {
  return { data: data ?? null, emittedAt: Date.now(), id: `evt_${crypto.randomUUID().replaceAll("-", "")}`, name, ...(key === undefined ? {} : { keyed: true }) }
}

async function markerMessage(name: string, key: string, source?: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(source ? [name, key, source] : [name, key])))
  return { idempotencyKey: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join(""), payload: null, topic: markerTopic }
}

function topicOf(listener: string): string {
  return `${eventsNamespace}:${listener}`
}

function readEvent(entry: OutboxEntry): StoredEvent {
  // SAFETY: only Events writes messages in its delivery namespace, with a `StoredEvent` payload.
  return entry.payload as StoredEvent
}

function toDelivery(entry: OutboxEntry): EventDelivery {
  const event = readEvent(entry)
  return {
    attempts: entry.attempts,
    createdAt: entry.createdAt,
    event: event.id,
    id: entry.id,
    listener: entry.topic.slice(eventsNamespace.length + 1),
    name: event.name,
    nextAttemptAt: entry.nextAttemptAt,
    ...(entry.sentAt === undefined ? {} : { sentAt: entry.sentAt }),
    ...(entry.lastError === undefined ? {} : { lastError: entry.lastError }),
    state: entry.state,
  }
}

function errorText(error: unknown): string {
  return `The listener threw ${isNativeError(error) && error.name ? error.name : "a value that is not an Error"}. See the server log.`
}

/** The events of one Database. `useEvents()` returns the one of the Default Database. */
export interface Events {
  /** Saves one delivery per listener that takes the event. Untyped: use `emit()` of `vite-hub/events`. */
  emit(name: string, data: unknown, options?: EmitOptions): Promise<EmitResult>
  /** The `db.batch()` statements of an event. Untyped: use `stageEvent()` of `vite-hub/events`. */
  stage(name: string, data: unknown, options?: Pick<EmitOptions, "key">): Promise<StagedEvent>
  /**
   * Runs the due deliveries, deletes the sent ones older than seven days, and the failed ones older than thirty. The
   * Schedule that the build adds calls it.
   */
  sweep(options?: { limit?: number, now?: number }): Promise<EventSweepResult>
  /** The newest deliveries first, without the event data. */
  deliveries(filter?: EventDeliveryFilter): Promise<EventDelivery[]>
  /** Runs a `failed` delivery again with new attempts. Returns `false` when no failed delivery has the id. */
  retry(id: string): Promise<boolean>
  /**
   * Runs the listener of one delivery again, as a new delivery of the same event, when it is `sent` or `failed`. Other
   * listeners do not run. Returns the new delivery id, or `undefined` when no delivery has the id or it is still
   * `pending`: a pending delivery runs by itself, so a replay would run its listener twice.
   */
  replay(id: string): Promise<string | undefined>
}

export interface CreateEventsOptions {
  sources?: EventSources
  /** How long a listener may run before its delivery counts as failed and retries. Default 30 seconds. */
  listenerTimeoutMs?: number
}

async function listenerTimeout(work: unknown, ms: number, name: string): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(`The listener "${name}" did not finish in ${Math.round(ms / 1000)} seconds. It runs again later.`), ms)
  })
  try {
    return await Promise.race([Promise.resolve(work).then(() => undefined), timeout])
  }
  finally {
    clearTimeout(timer)
  }
}

type EventDatabase = IdempotencyDatabase & { batch?: unknown, transaction?: unknown }

export function createEvents(db: EventDatabase, outbox: Outbox, { listenerTimeoutMs = defaultListenerTimeoutMs, sources }: CreateEventsOptions = {}): Events {
  let lastPrunedAt: number | undefined
  let orphanMarkersSwept = false
  async function executeListener(entry: OutboxEntry): Promise<string | undefined> {
    const event = readEvent(entry)
    const name = entry.topic.slice(eventsNamespace.length + 1)
    const fileListener = state().listeners.get(name)
    const packageListener = hubEventListener(name)
    try {
      const takes = fileListener ? fileListener.event === event.name : packageListener?.matches(event.name) === true
      if (!takes) return `The app has no listener "${name}" for "${event.name}".`
      // SAFETY: `emit()` saved `event.data` for `event.name`, and the listener takes that name.
      const delivered = { attempt: entry.attempts, data: event.data, emittedAt: event.emittedAt, id: event.id, listener: name, name: event.name } as HubEvent
      const handler = fileListener ? fileListener.handler(delivered) : packageListener?.handler(delivered)
      return await listenerTimeout(handler, listenerTimeoutMs, name)
    }
    catch (cause) {
      logFailure({ field: "events", fields: { event: event.id, listener: name, name: event.name, op: "listener" }, message: "Event listener failed", error: cause }, () => {
        console.error(`[vitehub] The event listener "${name}" failed on ${event.name}. It runs again later.`, cause)
      })
      return errorText(cause)
    }
  }

  async function run(entry: OutboxEntry, clock = Date.now): Promise<OutboxEntry["state"] | undefined> {
    const error = await executeListener(entry)
    return await outbox.settle(entry, { now: clock(), ...(error === undefined ? {} : { error }) })
  }

  async function sweep({ limit = 50, now = Date.now() }: { limit?: number, now?: number } = {}): Promise<EventSweepResult> {
    const result: EventSweepResult = { failed: 0, pending: 0, pruned: 0, sent: 0 }
    const started = Date.now()
    const clock = () => now + (Date.now() - started)
    await relay?.sweep(limit, now, now - sentRetentionMs)
    const batchSize = Math.max(1, Math.floor((claimLeaseMs - 30_000) / Math.max(1, listenerTimeoutMs)))
    let remaining = limit
    while (remaining > 0) {
      const size = Math.min(batchSize, remaining)
      const entries = await outbox.claim({ dueBy: now, limit: size, namespace: eventsNamespace, now: clock() })
      if (entries.length === 1) {
        const settled = await run(entries[0]!, clock)
        if (settled) result[settled]++
      }
      else if (entries.length > 1) {
        const outcomes: Array<{ entry: OutboxEntry, options: OutboxSettleOptions }> = []
        for (const entry of entries) {
          const error = await executeListener(entry)
          outcomes.push({ entry, options: { now: clock(), ...(error === undefined ? {} : { error }) } })
        }
        const settledStates = outbox.settleMany
          ? await outbox.settleMany(outcomes)
          : await Promise.all(outcomes.map(({ entry, options }) => outbox.settle(entry, options)))
        for (const settled of settledStates) {
          if (settled) result[settled]++
        }
      }
      if (entries.length < size) break
      remaining -= entries.length
    }
    if (lastPrunedAt === undefined || now < lastPrunedAt || now - lastPrunedAt >= pruneIntervalMs) {
      lastPrunedAt = now
      try {
        const prunedKeys = new Set<string>()
        result.pruned = outbox.pruneSweep
          ? await outbox.pruneSweep({ namespace: eventsNamespace, sentBefore: now - sentRetentionMs, failedBefore: now - failedRetentionMs, prunedKeys })
          : (await outbox.prune(now - sentRetentionMs, { namespace: eventsNamespace }))
            + (await outbox.prune(now - failedRetentionMs, { namespace: eventsNamespace, state: "failed" }))
        if (!orphanMarkersSwept) {
          await outbox.pruneGroups(markerTopic, eventsNamespace)
          orphanMarkersSwept = true
        }
        else if (result.pruned > 0) {
          await outbox.pruneGroups(markerTopic, eventsNamespace, prunedKeys.size > 0 ? [...prunedKeys] : undefined)
        }
      }
      catch (error) {
        // Earlier deletes may have committed before a later prune statement failed.
        orphanMarkersSwept = false
        throw error
      }
    }
    return result
  }

  async function deliver(id: string): Promise<void> {
    for (const entry of await outbox.claim({ id, namespace: eventsNamespace })) await run(entry)
  }

  async function transact<T>(callback: (tx: unknown) => Promise<T>): Promise<T> {
    const transactionMethod = db.transaction
    if (typeof transactionMethod !== "function") throw databaseErrorDiagnostics.DATABASE_AFTER_COMMIT_NO_TRANSACTION()
    return await Reflect.apply(transactionMethod, db, [callback])
  }

  async function statements(event: StoredEvent, messages: OutboxMessage[], marker: OutboxMessage | undefined, ifChanged = false, onCommit: (id: string) => unknown = deliver) {
    const group = marker && await outbox.statement(marker, () => {}, { id: event.id, ifChanged })
    const deliveries = []
    for (const message of messages) deliveries.push(await outbox.statement(message, onCommit, { createdAt: event.emittedAt, requires: group?.id }))
    return group ? [group, ...deliveries] : deliveries
  }

  function messagesFor(event: StoredEvent, listeners: string[]): OutboxMessage[] {
    return listeners.map(listener => ({ idempotencyKey: event.id, payload: event, topic: topicOf(listener) }))
  }

  async function save({ event, listeners }: EventPublication, marker: OutboxMessage | undefined, transaction?: unknown, onCommit: (id: string) => unknown = deliver): Promise<EmitResult> {
    const { id } = event
    const messages = messagesFor(event, listeners)
    const publish = async (tx: unknown): Promise<EmitResult> => {
      const group = marker && await outbox.stage(tx, marker, () => {}, { id })
      if (group?.duplicate) return { duplicate: true, id: group.id, listeners }
      for (const message of messages) await outbox.stage(tx, message, onCommit, { createdAt: event.emittedAt })
      return { duplicate: false, id, listeners }
    }
    if (transaction) return await publish(transaction)
    const batch = db.batch
    if (typeof batch !== "function") return await transact(publish)
    const staged = await statements(event, messages, marker, false, onCommit)
    await Reflect.apply(batch, db, [staged.map(item => item.statement)])
    const [saved] = marker ? await outbox.list({ keyFamily: marker.idempotencyKey, namespace: markerNamespace, topic: markerTopic, limit: 1 }) : []
    return { duplicate: saved !== undefined && saved.id !== id, id: saved?.id ?? id, listeners }
  }

  const relay = sources && createEventRelay(sources, outbox, async (publication, key, immediate) => {
    const marker = { topic: markerTopic, idempotencyKey: key, payload: null }
    await save(publication, marker, undefined, immediate ? deliver : () => {})
  })

  async function prepare(database: unknown, key: string | undefined, event: StoredEvent, listeners: string[]) {
    const source = sources?.name(database)
    if (!source || !relay) return
    const marker = await markerMessage(event.name, key ?? event.id, source)
    return await relay.prepare(source, { event, listeners }, marker.idempotencyKey)
  }

  return {
    async emit(name: string, data: unknown, { key, transaction, database }: HubEventEmitOptions = {}): Promise<EmitResult> {
      const listeners = listenersOf(name)
      const event = newEvent(name, data, key)
      const { id } = event
      if (!listeners.length) return { duplicate: false, id, listeners }
      const transfer = transaction && await prepare(database, key, event, listeners)
      if (transfer) {
        const result = await transfer.source.stage(transaction, transfer.message, transfer.deliver, { id })
        return { ...result, listeners }
      }
      const marker = key === undefined ? undefined : await markerMessage(name, key)
      return await save({ event, listeners }, marker, transaction)
    },
    async stage(name: string, data: unknown, { key, ifChanged, database }: HubEventStageOptions = {}): Promise<StagedEvent> {
      const event = newEvent(name, data, key)
      const listeners = listenersOf(name)
      if (!listeners.length) return { id: event.id, statements: [] }
      const transfer = await prepare(database, key, event, listeners)
      const staged = transfer
        ? [await transfer.source.statement(transfer.message, transfer.deliver, { id: event.id, ifChanged })]
        : await statements(event, messagesFor(event, listeners), key === undefined ? undefined : await markerMessage(name, key), ifChanged)
      // SAFETY: `outbox.statement()` builds each statement with `run()` or `execute()` of the producer Database, a Drizzle batch item.
      return { id: event.id, statements: staged.map(item => item.statement as EventBatchStatement) }
    },
    sweep,
    async deliveries({ event, limit, listener, state: deliveryState }: EventDeliveryFilter = {}): Promise<EventDelivery[]> {
      const entries = await outbox.list({ ...(event ? { keyFamily: event } : {}), ...(limit === undefined ? {} : { limit }), namespace: eventsNamespace, ...(deliveryState ? { state: deliveryState } : {}), ...(listener ? { topic: topicOf(listener) } : {}) })
      return entries.map(toDelivery)
    },
    async retry(id: string): Promise<boolean> {
      if (!await outbox.retry(id, { namespace: eventsNamespace })) return false
      await deliver(id)
      return true
    },
    async replay(id: string): Promise<string | undefined> {
      const [entry] = await outbox.list({ id, namespace: eventsNamespace })
      if (!entry || entry.state === "pending") return
      const event = readEvent(entry)
      const message = { idempotencyKey: `${event.id}:replay:${crypto.randomUUID()}`, payload: event, topic: entry.topic }
      const insert = event.keyed ? { requires: event.id } : undefined
      const batch = db.batch
      if (typeof batch === "function") {
        const staged = await outbox.statement(message, deliver, insert)
        await Reflect.apply(batch, db, [[staged.statement]])
        const [saved] = await outbox.list({ id: staged.id, namespace: eventsNamespace })
        return saved?.id
      }
      const staged = await transact(async tx => await outbox.stage(tx, message, deliver, insert))
      return staged.duplicate ? undefined : staged.id
    },
  }
}

/** Turns on the seam of `@vite-hub/runtime/internal/hub-events`, so ViteHub packages emit their events. */
export function installEventsSeam(events: () => Events, ownsDatabase?: (database: unknown) => boolean): void {
  installHubEventEmitter({
    ownsDatabase,
    emit: async (name, data, options) => await events().emit(name, data, options),
    stage: async (name, data, options) => await events().stage(name, data, options),
    listens: name => listenersOf(name).length > 0,
  })
}
