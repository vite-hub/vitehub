/**
 * The seam between ViteHub producers and Events. A producer, such as Forms, calls `emitHubEvent()` after a change it
 * owns. The call does nothing until the app turns Events on, which installs the emitter, and nothing for an event that
 * no listener takes. Built-in events carry ids and metadata only, never submitted values, message text, or secrets.
 */
import type { RunFailedError } from "./run-failed.ts"

/** The events that ViteHub packages emit. Apps add their own by augmenting `HubEvents` of `vite-hub/events`. */
export interface BuiltinHubEvents {
  "auth.event": { type: string, user?: string }
  "blob.upload": { pathname: string, size: number, contentType?: string }
  "comments.comment": { thread: string, message: string }
  "content.publish": { path: string }
  "forms.submit": { form: string, submission: string }
  "invocation.failed": { agent: string | null, invocationId: string, error: RunFailedError, failedAt: string }
  "schedule.failed": { schedule: string, runId: string, error: RunFailedError, failedAt: string }
  "workflow.failed": { workflow: string, runId: string, error: RunFailedError, failedAt: string }
}

export interface HubEventEmitOptions {
  /** The `tx` of a Default Database transaction. The event exists only when it commits. */
  transaction?: object
  /** Two emits of one event name with the same key are one event. */
  key?: string
}

export interface HubEventEmitter {
  emit: (name: string, data: unknown, options: HubEventEmitOptions) => Promise<unknown>
  listens: (name: string) => boolean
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

/**
 * Emits a built-in event when the app turned Events on and a listener takes it. With `transaction`, it saves the event
 * in that transaction, so a rollback drops it. A save that fails throws, and the caller decides if its change fails too.
 */
export async function emitHubEvent<Name extends keyof BuiltinHubEvents>(name: Name, data: BuiltinHubEvents[Name], options: HubEventEmitOptions = {}): Promise<void> {
  const emitter = slot()[emitterKey]
  if (emitter?.listens(name)) await emitter.emit(name, data, options)
}
