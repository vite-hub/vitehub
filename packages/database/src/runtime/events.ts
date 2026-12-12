/**
 * Typed, durable app events on the outbox of the Default Database. Each listener file of `server/events/` is one
 * consumer, named by its file. A ViteHub package can also register a package listener, such as `@webhooks`, with
 * `registerHubEventListener()`: it needs no file, and it takes events whatever the order of installs. `emit()` saves one
 * outbox message per listener that takes the event, with the topic `events:<listener>`, in the caller's transaction or
 * `db.batch()`. After the commit, each message runs its own listener only, and records the result alone, so a failed
 * listener retries with backoff and never runs the others again. A retry never waits for the next emit: `sweep()` runs
 * the due messages, and the build adds a Schedule for it when Events are on. A process that stops mid-run leaves the
 * message claimed for five minutes, then the next sweep runs it. The outbox namespace keeps these messages away from
 * the Queue sweep.
 *
 * The event id is stable: retries and replays keep it, and an emit with a `key` derives it from the key, so a second
 * emit is the same event for 7 days after its delivery is sent, and for 30 days after a failed one. Reads for
 * operators return metadata only, never the event data or the message of an error that a listener threw.
 */
import { hubEventListener, hubEventListenerNames, installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { logFailure } from "@vite-hub/internal/runtime/request-log"

import type { HubEventName, HubEvents } from "../events.ts"
import type { Outbox, OutboxEntry } from "./outbox.ts"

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

interface StoredEvent {
  id: string
  name: string
  data: unknown
  emittedAt: number
}

export const eventsNamespace = "events"
const sentRetentionMs = 7 * 24 * 60 * 60 * 1000
const failedRetentionMs = 30 * 24 * 60 * 60 * 1000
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
    if (!listenerName.test(name)) throw new TypeError(`[vitehub] The event listener name ${JSON.stringify(name)} must use lowercase letters, digits, and dashes.`)
    current.set(name, listener)
  }
}

export function listenersOf(name: string): string[] {
  return [...[...state().listeners].filter(([, listener]) => listener.event === name).map(([listener]) => listener), ...hubEventListenerNames(name)].sort()
}

async function eventId(name: string, key: string | undefined): Promise<string> {
  if (key === undefined) return `evt_${crypto.randomUUID().replaceAll("-", "")}`
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${name}\n${key}`))
  return `evt_${[...new Uint8Array(digest).slice(0, 16)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`
}

function topicOf(listener: string): string {
  return `${eventsNamespace}:${listener}`
}

function readEvent(entry: OutboxEntry): StoredEvent {
  // SAFETY: `emit()` and `replay()` write the payload of every `events:` message as a `StoredEvent`.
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

class DeliveryError extends Error {}

function errorText(error: unknown): string {
  if (error instanceof DeliveryError) return error.message
  return `The listener threw ${error instanceof Error && error.name ? error.name : "a value that is not an Error"}. See the server log.`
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
  /** How long a listener may run before its delivery counts as failed and retries. Default 30 seconds. */
  listenerTimeoutMs?: number
}

async function withTimeout<T>(work: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeliveryError(`The listener "${name}" did not finish in ${Math.round(ms / 1000)} seconds. It runs again later.`)), ms)
  })
  try {
    return await Promise.race([work, timeout])
  }
  finally {
    clearTimeout(timer)
  }
}

export function createEvents(db: object, outbox: Outbox, { listenerTimeoutMs = defaultListenerTimeoutMs }: CreateEventsOptions = {}): Events {
  async function run(entry: OutboxEntry): Promise<OutboxEntry["state"] | undefined> {
    const event = readEvent(entry)
    const name = entry.topic.slice(eventsNamespace.length + 1)
    const fileListener = state().listeners.get(name)
    const packageListener = hubEventListener(name)
    let error: string | undefined
    try {
      const takes = fileListener ? fileListener.event === event.name : packageListener?.matches(event.name) === true
      if (!takes) throw new DeliveryError(`The app has no listener "${name}" for "${event.name}".`)
      // SAFETY: `emit()` saved `event.data` for `event.name`, and the listener takes that name.
      const delivered = { attempt: entry.attempts, data: event.data, emittedAt: event.emittedAt, id: event.id, listener: name, name: event.name } as HubEvent
      const handler = fileListener ? fileListener.handler(delivered) : packageListener?.handler(delivered)
      await withTimeout(Promise.resolve(handler), listenerTimeoutMs, name)
    }
    catch (cause) {
      error = errorText(cause)
      logFailure({ field: "events", fields: { event: event.id, listener: name, name: event.name, op: "listener" }, message: "Event listener failed", error: cause }, () => {
        console.error(`[vitehub] The event listener "${name}" failed on ${event.name}. It runs again later.`, cause)
      })
    }
    return await outbox.settle(entry, error === undefined ? {} : { error })
  }

  async function sweep({ limit = 50, now = Date.now() }: { limit?: number, now?: number } = {}): Promise<EventSweepResult> {
    const result: EventSweepResult = { failed: 0, pending: 0, pruned: 0, sent: 0 }
    for (const entry of await outbox.claim({ limit, namespace: eventsNamespace, now })) {
      const settled = await run(entry)
      if (settled) result[settled]++
    }
    result.pruned = await outbox.prune(now - sentRetentionMs, { namespace: eventsNamespace })
    result.pruned += await outbox.prune(now - failedRetentionMs, { namespace: eventsNamespace, state: "failed" })
    return result
  }

  async function deliver(id: string): Promise<void> {
    for (const entry of await outbox.claim({ id, namespace: eventsNamespace })) await run(entry)
  }

  async function write(messages: { listener: string, key: string, event: StoredEvent }[], transaction: object | undefined): Promise<{ duplicate: boolean, id: string }[]> {
    const outboxMessages = messages.map(message => ({ idempotencyKey: message.key, payload: message.event, topic: topicOf(message.listener) }))
    if (transaction) {
      const staged: { duplicate: boolean, id: string }[] = []
      for (const message of outboxMessages) staged.push(await outbox.stage(transaction, message, deliver))
      return staged
    }
    const batch: unknown = Reflect.get(db, "batch")
    const transact: unknown = Reflect.get(db, "transaction")
    if (typeof batch === "function") {
      const statements = await Promise.all(outboxMessages.map(async message => await outbox.statement(message, deliver)))
      await Reflect.apply(batch, db, [statements.map(item => item.statement)])
      return await Promise.all(statements.map(async ({ id }) => ({ duplicate: !(await outbox.list({ id, namespace: eventsNamespace })).length, id })))
    }
    if (typeof transact !== "function") throw new TypeError("[vitehub] Events need a Database with `transaction()` or `batch()`.")
    const staged: { duplicate: boolean, id: string }[] = await Reflect.apply(transact, db, [async (tx: object) => await write(messages, tx)])
    return staged
  }

  return {
    async emit(name: string, data: unknown, { key, transaction }: EmitOptions = {}): Promise<EmitResult> {
      const listeners = listenersOf(name)
      const id = await eventId(name, key)
      if (!listeners.length) return { duplicate: false, id, listeners }
      const event: StoredEvent = { data: data ?? null, emittedAt: Date.now(), id, name }
      const staged = await write(listeners.map(listener => ({ event, key: id, listener })), transaction)
      return { duplicate: staged.every(item => item.duplicate), id, listeners }
    },
    async stage(name: string, data: unknown, { key }: Pick<EmitOptions, "key"> = {}): Promise<StagedEvent> {
      const id = await eventId(name, key)
      const event: StoredEvent = { data: data ?? null, emittedAt: Date.now(), id, name }
      const staged = await Promise.all(listenersOf(name).map(async listener => await outbox.statement({ idempotencyKey: id, payload: event, topic: topicOf(listener) }, deliver)))
      // SAFETY: `outbox.statement()` builds each statement with `run()` or `execute()` of the Default Database, a Drizzle batch item.
      return { id, statements: staged.map(item => item.statement as EventBatchStatement) }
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
      const [staged] = await write([{ event, key: `${event.id}:replay:${crypto.randomUUID()}`, listener: toDelivery(entry).listener }], undefined)
      return staged?.id
    },
  }
}

/** Turns on the seam of `@vite-hub/runtime/internal/hub-events`, so ViteHub packages emit their events. */
export function installEventsSeam(events: () => Events): void {
  installHubEventEmitter({
    emit: async (name, data, options) => await events().emit(name, data, options),
    stage: async (name, data, options) => await events().stage(name, data, options),
    listens: name => listenersOf(name).length > 0,
  })
}
