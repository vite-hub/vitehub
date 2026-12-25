/**
 * The events that ViteHub packages emit. Apps add their own by augmenting `HubEvents` of `vite-hub/events`.
 *
 * The seam between ViteHub producers and Events. A producer, such as Forms, calls `emitHubEvent()` after a change it
 * owns. The call does nothing until the app turns Events on, which installs the emitter, and nothing for an event that
 * no listener takes. Built-in events carry ids and metadata only, never submitted values, message text, or secrets.
 *
 * A ViteHub package that consumes events, such as Webhooks, registers a package listener here. It needs no file in
 * `server/events/`, and it does not depend on the order in which the app installs its file listeners. Failed runs of an
 * Invocation, a Schedule, or a Workflow have their own channel in `run-failed.ts`, not an event.
 */
import { runtimeErrorDiagnostics } from "../error-diagnostics.ts"

export interface BuiltinHubEvents {
  "auth.event": { type: string, user?: string }
  "blob.upload": { store: string, pathname: string, size: number, contentType?: string }
  "comments.comment": { thread: string, message: string }
  "content.publish": { path: string, tenant: string | null, collection: string, id: string }
  "forms.submit": { form: string, submission: string }
}

export interface HubEventEmitOptions {
  /** The Database on which the producer writes. Omit for the Default Database. */
  database?: object
  /** The `tx` of a Database transaction. The event exists only when it commits. */
  transaction?: object
  /** Two emits of one event name with the same key are one event. */
  key?: string
}

/** In a SQLite batch a keyed marker can depend on the preceding write changing one row. */
export type HubEventStageOptions = Pick<HubEventEmitOptions, "database"> & (
  | { key?: string, ifChanged?: false }
  | { key: string, ifChanged: true }
)

/** The statements that save an event, for `db.batch([...])`. Listeners run after the batch commits. */
export interface HubEventStaged {
  statements: readonly object[]
}

export interface HubEventEmitter {
  ownsDatabase?: (database: unknown) => boolean
  emit: (name: string, data: unknown, options: HubEventEmitOptions) => Promise<unknown>
  stage: (name: string, data: unknown, options: HubEventStageOptions) => Promise<HubEventStaged>
  listens: (name: string) => boolean
}

/** What a package listener gets. `id` stays the same for every retry and replay of the event. */
export interface HubPackageEvent {
  id: string
  name: string
  data: unknown
  emittedAt: number
  attempt: number
  listener: string
}

/** A listener that a ViteHub package owns. Its delivery topic is `events:<name>`, so `name` starts with `@`. */
export interface HubPackageEventListener {
  /** Whether the listener takes the event `name`. It runs on every emit, so keep it cheap. */
  matches: (name: string) => boolean
  handler: (event: HubPackageEvent) => unknown
}

const emitterKey = Symbol.for("vitehub.runtime.hubEvents")

function slot(): { [emitterKey]?: HubEventEmitter } {
  // SAFETY: only this module reads and writes `emitterKey` on `globalThis`.
  return globalThis as { [emitterKey]?: HubEventEmitter }
}

/** Events calls it when the app has listeners. `undefined` turns the seam off again. */
export function installHubEventEmitter(emitter: HubEventEmitter | undefined): void {
  slot()[emitterKey] = emitter
}

/** Whether a listener takes `name`. A producer can skip building the data when it is `false`. */
export function hasHubEventListeners(name: keyof BuiltinHubEvents): boolean {
  return slot()[emitterKey]?.listens(name) ?? false
}

/** Whether the event can be saved on the same connection as the producer's write. */
export function canStageHubEvent(name: keyof BuiltinHubEvents, database: unknown): boolean {
  const emitter = slot()[emitterKey]
  return emitter?.listens(name) === true && emitter.ownsDatabase?.(database) === true
}

/**
 * Emits a built-in event when the app turned Events on and a listener takes it. With `transaction`, it saves the event
 * in that transaction, so a rollback drops it. A save that fails throws, and the caller decides if its change fails too.
 */
export async function emitHubEvent<Name extends keyof BuiltinHubEvents>(name: Name, data: BuiltinHubEvents[Name], options: HubEventEmitOptions = {}): Promise<void> {
  const emitter = slot()[emitterKey]
  if (emitter?.listens(name)) await emitter.emit(name, data, options)
}

/** Retry the save once with the same key if the write has already committed. A restart can still lose the event. */
export async function emitCommittedHubEvent<Name extends keyof BuiltinHubEvents>(name: Name, data: BuiltinHubEvents[Name], key: string, onFailure?: (error: unknown) => void): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await emitHubEvent(name, data, { key })
    }
    catch (error) {
      if (attempt === 1) continue
      if (onFailure) onFailure(error)
      else console.warn(`[vitehub] The write succeeded but ViteHub could not save the ${name} event.`)
    }
  }
}

const packageListenersKey = Symbol.for("vitehub.runtime.hubEventListeners")
const packageListenerName = /^@[a-z0-9][a-z0-9-]*$/

function packageListeners(): Map<string, HubPackageEventListener> {
  // SAFETY: only this module reads and writes `packageListenersKey` on `globalThis`.
  const holder = globalThis as { [packageListenersKey]?: Map<string, HubPackageEventListener> }
  return holder[packageListenersKey] ??= new Map()
}

/**
 * Registers or replaces the package listener `name`, such as `@webhooks`. The name is reserved: a file in
 * `server/events/` cannot use it, and its deliveries keep it, so keep it stable. Call it when the package loads.
 */
export function registerHubEventListener(name: `@${string}`, listener: HubPackageEventListener): void {
  if (!packageListenerName.test(name)) throw runtimeErrorDiagnostics.RUNTIME_EVENT_LISTENER_NAME_INVALID({ name })
  packageListeners().set(name, listener)
}

export function hubEventListener(name: string): HubPackageEventListener | undefined {
  return packageListeners().get(name)
}

/** The names of the package listeners that take the event `name`. */
export function hubEventListenerNames(name: string): string[] {
  const names: string[] = []
  for (const [id, listener] of packageListeners()) {
    if (listener.matches(name)) names.push(id)
  }
  return names
}

/**
 * The statements that save a built-in event, for `db.batch([...])` on Cloudflare D1. Returns none when the app has not
 * turned Events on or no listener takes the event, so a producer adds them to its batch without a check.
 */
export async function stageHubEvent<Name extends keyof BuiltinHubEvents>(name: Name, data: BuiltinHubEvents[Name], options: HubEventStageOptions = {}): Promise<HubEventStaged> {
  const emitter = slot()[emitterKey]
  return emitter?.listens(name) ? await emitter.stage(name, data, options) : { statements: [] }
}
