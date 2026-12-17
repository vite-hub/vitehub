import { table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { consoleRequestError } from "../../console/runtime/server/request.ts"

import { getConsoleDatabase } from "../../console/runtime/server/database.ts"
import { defineConsoleOperation, optionalCount, optionalText } from "../../console/runtime/server/operations.ts"

import type { EventDelivery, EventDeliveryFilter, Events } from "@vite-hub/database/events"
import type { AnyOperation } from "@vite-hub/internal/operations"

const databasesBrowse = defineConsoleOperation({
  cli: { command: ["database", "rows"], positional: ["table"] },
  description: "Read the rows of a database table, one page at a time. Without a table it reads the tables only.",
  input: v.strictObject({
    database: optionalText,
    direction: v.optional(v.picklist(["asc", "desc"])),
    limit: optionalCount,
    offset: optionalCount,
    search: optionalText,
    sort: optionalText,
    table: optionalText,
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "databases.browse",
  run: async (input, ctx) => {
    const result = await (await import("./database.get.ts")).browseConsoleDatabase(input)
    if (input.table && ctx.caller !== "ui" && result.table !== input.table) {
      throw consoleRequestError(404, `The database has no table "${input.table}".`)
    }
    return result
  },
  section: "databases",
})

const databasesTables = defineConsoleOperation({
  cli: { command: ["database", "tables"] },
  description: "List the tables of a database with their columns and relationships.",
  input: v.strictObject({ database: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "databases.tables",
  run: async input => {
    const { database, databases, relationships, tables } = await (await import("./database.get.ts")).browseConsoleDatabase(input)
    return { database, databases, relationships, tables }
  },
  section: "databases",
})

const databasesMigrations = defineConsoleOperation({
  cli: { command: ["database", "migrations"] },
  description: "List the migrations of each database, or of one, as applied or pending in the live database. A pending migration lists the data loss that a migration run would refuse.",
  input: v.strictObject({ database: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "databases.migrations",
  run: async ({ database }) => {
    const inspection = getConsoleDatabase()
    if (database && !inspection.names.includes(database)) throw consoleRequestError(404, `The app has no database "${database}".`)
    if (!inspection.migrationStatus) throw consoleRequestError(404, "This build does not report migrations.")
    return { databases: await inspection.migrationStatus(database) }
  },
  section: "databases",
})

const deliveryId = v.pipe(v.string(), v.minLength(1), v.description("The delivery id, from `events.deliveries`."))

/** One run of one listener for one event. It has no event data, and no error text: `failed` says that an attempt failed. */
export interface ConsoleEventDelivery {
  id: string
  event: string
  name: string
  listener: string
  state: EventDelivery["state"]
  attempts: number
  nextAttemptAt: number
  createdAt: number
  sentAt?: number
  failed: boolean
}

function safeDelivery({ lastError, ...delivery }: EventDelivery): ConsoleEventDelivery {
  return { ...delivery, failed: lastError !== undefined }
}

function formatDeliveries({ deliveries }: { deliveries: ConsoleEventDelivery[] }): string {
  if (!deliveries.length) return "No event deliveries.\n"
  return `${table([
    ["ID", "EVENT", "NAME", "LISTENER", "STATE", "ATTEMPTS", "NEXT ATTEMPT OR SENT AT", "FAILED"],
    ...deliveries.map(item => [item.id, item.event, item.name, item.listener, item.state, String(item.attempts), new Date(item.sentAt ?? item.nextAttemptAt).toISOString(), item.failed ? "yes" : "-"]),
  ])}\n`
}

/** These operations load Events only on a call, after the app has installed its Default Database. */
export function eventConsoleOperations(events: () => Promise<Pick<Events, "deliveries" | "retry" | "replay">>): readonly AnyOperation[] {
  const eventsDeliveries = defineConsoleOperation<"events.deliveries", EventDeliveryFilter, { deliveries: ConsoleEventDelivery[] }>({
    cli: { format: formatDeliveries },
    description: "List the deliveries of app events, newest first: one per file or package listener. Filter by listener, state (`pending`, `sent`, or `failed`), or event id. A delivery has its event id, name, listener, state, and attempts. It never has the event data or the error text.",
    input: v.strictObject({
      event: v.optional(v.pipe(v.string(), v.minLength(1), v.description("The event id, such as evt_..."))),
      limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500), v.description("Deliveries to list, from 1 to 500. Default: 100."))),
      listener: v.optional(v.pipe(v.string(), v.minLength(1), v.description("The file name of the listener, without its extension."))),
      state: v.optional(v.picklist(["failed", "pending", "sent"])),
    }),
    kind: "read",
    mcp: { catalog: true },
    name: "events.deliveries",
    run: async (input) => {
      return { deliveries: (await (await events()).deliveries(input)).map(safeDelivery) }
    },
    section: "databases",
  })

  const eventsRetry = defineConsoleOperation({
    cli: { format: () => "The delivery runs again with new attempts.\n", positional: ["id"] },
    description: "Run a failed event delivery again with new attempts. Only the listener of this delivery runs.",
    input: v.strictObject({ id: deliveryId }),
    invoke: true,
    kind: "write",
    mcp: { catalog: true },
    name: "events.retry",
    run: async ({ id }) => {
      if (!await (await events()).retry(id)) throw consoleRequestError(404, "No failed event delivery has this id.")
      return { retried: true }
    },
    report: (_output, { id }) => `The delivery ${id} runs again with new attempts.`,
    section: "databases",
  })

  const eventsReplay = defineConsoleOperation({
    cli: { format: ({ delivery }) => `Saved the delivery ${delivery}. Only its listener runs again.\n`, positional: ["id"] },
    description: "Run the listener of a finished event delivery (`sent` or `failed`) again, as a new delivery of the same event. No other listener runs. It can repeat a side effect that the first run already did, so the call needs confirmation.",
    input: v.strictObject({ id: deliveryId }),
    invoke: true,
    kind: "destructive",
    mcp: { catalog: true },
    name: "events.replay",
    run: async ({ id }) => {
      const delivery = await (await events()).replay(id)
      if (!delivery) throw consoleRequestError(404, "No finished event delivery has this id.")
      return { delivery }
    },
    report: ({ delivery }) => `Saved the delivery ${delivery}. Only its listener runs again.`,
    section: "databases",
  })

  return [eventsDeliveries, eventsReplay, eventsRetry]
}

/** The Console operations of the Databases section. The Console registers them only when the app has a Database. */
export const databaseConsoleOperations: readonly AnyOperation[] = [
  databasesBrowse,
  databasesMigrations,
  databasesTables,
]

export const eventDeliveryOperations: readonly AnyOperation[] = eventConsoleOperations(async () => (await import("@vite-hub/database/events")).useEvents())
