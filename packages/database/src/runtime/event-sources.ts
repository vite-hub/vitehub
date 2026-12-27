/**
 * A package that writes to a named Database saves one message with the write, with the original event ID, time and
 * listeners. Its commit hook forwards that message to the Default Database, where Events owns all listener deliveries.
 * A durable list of source names lets the scheduled sweep resume after a crash without opening unrelated Databases.
 * A failed transfer keeps retrying. It never uses a listener's attempt budget.
 */
import { logFailure } from "@vite-hub/internal/runtime/request-log"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import type { Outbox, OutboxEntry, OutboxMessage } from "./outbox.ts"

const sourceNamespace = "vitehub-event-sources"
const relayNamespace = "vitehub-event-relay"

export interface EventSources {
  name(database: unknown): string | undefined
  open(name: string): Outbox | undefined
  configured(): boolean
}

export interface EventPublication {
  event: { id: string, name: string, data: unknown, emittedAt: number, keyed?: true }
  listeners: string[]
}

function reportFailure(error: unknown, database: string) {
  logFailure({ field: "events", fields: { database, op: "forward" }, message: "Event transfer failed", error }, () => {
    console.error(`[vitehub] Could not transfer events from Database "${database}". The next sweep tries again.`, error)
  })
}

export function createEventRelay(sources: EventSources, index: Outbox, publish: (publication: EventPublication, key: string, immediate: boolean) => Promise<void>) {
  const registered = new Set<string>()

  async function forward(database: string, source: Outbox, entry: OutboxEntry, immediate: boolean, now?: number) {
    try {
      // SAFETY: prepare() stores the publication in this namespace with the original listener list.
      await publish(entry.payload as EventPublication, entry.idempotencyKey, immediate)
    }
    catch (error) {
      reportFailure(error, database)
      await source.settle(entry, { error: "Could not save event deliveries in the Default Database.", maxAttempts: Number.MAX_SAFE_INTEGER, now })
      return
    }
    await source.settle(entry, { now })
  }

  async function prepare(database: string, publication: EventPublication, key: string) {
    const source = sources.open(database)
    if (!source) throw databaseErrorDiagnostics.DATABASE_NOT_FOUND({ database })
    if (!registered.has(database)) {
      const row = await index.statement({ idempotencyKey: database, payload: null, topic: `${sourceNamespace}:database` }, () => {}, { marker: true })
      await row.statement
      registered.add(database)
    }
    const message: OutboxMessage = { idempotencyKey: key, payload: publication, topic: `${relayNamespace}:publish` }
    const deliver = async (id: string) => {
      for (const entry of await source.claim({ id, namespace: relayNamespace })) await forward(database, source, entry, true)
    }
    return { source, message, deliver }
  }

  async function sweep(limit: number, now: number, pruneBefore: number) {
    if (!sources.configured()) return
    const names = await index.list({ namespace: sourceNamespace, limit: Number.MAX_SAFE_INTEGER })
    for (const { idempotencyKey: database } of names) {
      try {
        const source = sources.open(database)
        if (!source) continue
        for (const entry of await source.claim({ limit, namespace: relayNamespace, now })) await forward(database, source, entry, false, now)
        await source.prune(pruneBefore, { namespace: relayNamespace })
      }
      catch (error) {
        reportFailure(error, database)
      }
    }
  }

  return { prepare, sweep }
}
