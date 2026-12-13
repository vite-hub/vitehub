/**
 * `vite-hub/events`: typed app events that survive a crash. A listener is the default export of a file in
 * `server/events/`, made with `on()`; the build installs them. `emit()` saves one delivery per listener in the Default
 * Database, in the caller's transaction when it passes one, and runs each listener after the commit. Each delivery
 * retries alone. `useEvents()` reads deliveries without their data, retries and replays one, and sweeps due ones.
 * A package listener, such as `@webhooks`, takes events without a file. Enable Schedule for automatic sweeps.
 */
import { databases } from "@vite-hub/database/runtime/registry"
import { transactionDatabase } from "./runtime/after-commit.ts"
import { lookupDrizzleDatabase as lookup } from "./idempotency.ts"
import { useOutbox } from "./outbox.ts"
import { createEvents, installEventListeners, installEventsSeam } from "./runtime/events.ts"

import type { BuiltinHubEvents } from "@vite-hub/runtime/internal/hub-events"
import type { EmitOptions, EmitResult, EventListener, Events, StagedEvent } from "./runtime/events.ts"

export { on } from "./runtime/events.ts"
export type { EmitOptions, EmitResult, EventBatchStatement, EventDelivery, EventDeliveryFilter, EventListener, Events, EventSweepResult, HubEvent, StagedEvent } from "./runtime/events.ts"

/**
 * The events of the app, by name. ViteHub declares its built-in events here. Declare your own with a module
 * augmentation:
 *
 * @example
 * declare module "vite-hub/events" {
 *   interface HubEvents {
 *     "order.paid": { order: string }
 *   }
 * }
 */
export interface HubEvents extends BuiltinHubEvents {}

export type HubEventName = keyof HubEvents & string

const events = new WeakMap<object, Events>()

function sourceName(database: unknown) {
  if (typeof database !== "object" || database === null) return
  if (database === lookup().db) return
  return Object.keys(databases).find(name => name !== "default" && databases[name]?.db === database)
}

function registeredDatabase(database: unknown) {
  if (typeof database !== "object" || database === null) return false
  const { db } = lookup()
  return database === db || sourceName(database) !== undefined || transactionDatabase(database) === transactionDatabase(db)
}

/** The Events of the Default Database: deliveries, `retry()`, `replay()`, and `sweep()` for a Schedule. */
export function useEvents(): Events {
  const { db } = lookup()
  let current = events.get(db)
  if (!current) {
    current = createEvents(db, useOutbox(), { sources: {
      name: sourceName,
      configured: () => Object.values(databases).some(entry => entry.db !== db && entry !== databases.default),
      open: database => Object.hasOwn(databases, database) ? useOutbox({ database }) : undefined,
    } })
    events.set(db, current)
  }
  return current
}

/**
 * Emits an event to each listener that takes it. With `transaction`, the event exists only when that transaction
 * commits, and the listeners run after the commit, before `db.transaction()` resolves. Without it, the event is saved
 * at once. A listener that throws runs again later, alone.
 *
 * @example
 * await db.transaction(async (tx) => {
 *   await tx.insert(orders).values(order)
 *   await emit("order.paid", { order: order.id }, { transaction: tx })
 * })
 */
export async function emit<Name extends HubEventName>(name: Name, data: HubEvents[Name], options: EmitOptions = {}): Promise<EmitResult> {
  return await useEvents().emit(name, data, options)
}

/**
 * The statements that save an event, for `db.batch([...])` on Cloudflare D1, which has no `db.transaction()`. The
 * listeners run after the batch commits.
 *
 * @example
 * const { statements } = await stageEvent("order.paid", { order: order.id })
 * await db.batch([db.insert(orders).values(order), ...statements])
 */
export async function stageEvent<Name extends HubEventName>(name: Name, data: HubEvents[Name], options: Pick<EmitOptions, "key"> = {}): Promise<StagedEvent> {
  return await useEvents().stage(name, data, options)
}

/** Installs the listeners by file name and turns on the events of ViteHub packages. The build calls it. */
export function installEvents(listeners: Record<string, EventListener>): void {
  installEventListeners(listeners)
  installEventsSeam(useEvents, registeredDatabase)
}
