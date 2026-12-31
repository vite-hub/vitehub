import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { afterEach, expect, it, vi } from "vitest"

import { appendAuthEvent, createDatabaseAuthEventStore } from "../src/events.ts"
import { recordSignUp } from "./event-helpers.ts"
import { managedEventDatabase } from "./support/http.ts"

import type { AuthEvent } from "../src/events.ts"

afterEach(() => { installHubEventEmitter(undefined); vi.restoreAllMocks() })

it("saves auth.event with the type and user id only, after the store recorded it", async () => {
  const emitted: { data: unknown, key: string | undefined }[] = []
  installHubEventEmitter({ listens: name => name === "auth.event", emit: async (_name, data, options) => { emitted.push({ data, key: options.key }) }, stage: async () => ({ statements: [] }) })
  const stored: AuthEvent[] = []
  await recordSignUp({ store: { append: async (event) => { stored.push(event) }, list: async () => ({ events: [] }), aggregate: async () => ({ days: [], totals: { signUps: 0, signIns: 0, activeUsers: 0, methods: {} } }) } })
  expect(emitted).toEqual([{ data: { type: "user.signed_up", user: "user-1" }, key: stored[0]!.id }])
})

function transactionStore() {
  const { db, sqlite } = managedEventDatabase()
  const dialect = new SQLiteDialect()
  const tx = {
    execute(query: Parameters<typeof db.all>[0]) {
      if (dialect.sqlToQuery(query).sql.startsWith("DO $$")) return []
      return db.all(query)
    },
  }
  const database = {
    ...tx,
    batch() { throw new Error("Postgres stages events in a transaction") },
    async transaction(work: (target: typeof tx) => Promise<void>) {
      sqlite.exec("BEGIN")
      try {
        await work(tx)
        sqlite.exec("COMMIT")
      }
      catch (error) {
        sqlite.exec("ROLLBACK")
        throw error
      }
    },
  }
  return { database, sqlite, tx, store: createDatabaseAuthEventStore({ db: database }) }
}

it("joins the audit transaction only for a newly inserted auth event", async () => {
  const { database, sqlite, store, tx } = transactionStore()
  const emitted: unknown[] = []
  installHubEventEmitter({
    listens: name => name === "auth.event",
    ownsDatabase: value => value === database,
    stage: async () => ({ statements: [] }),
    emit: async (_name, data, options) => { emitted.push({ data, options, open: sqlite.isTransaction }) },
  })
  await recordSignUp({ store })
  const { events: [first] } = await store.list()
  await appendAuthEvent(store, first!)
  expect(emitted).toEqual([{ data: { type: "user.signed_up", user: "user-1" }, options: { key: first!.id, database, transaction: tx }, open: true }])
})

it("keeps the audit row on a delivery rollback and reports only the failing step", async () => {
  const { database, sqlite, store } = transactionStore()
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const callbacks: string[] = []
  const attempts: unknown[] = []
  installHubEventEmitter({
    listens: name => name === "auth.event",
    ownsDatabase: value => value === database,
    stage: async () => ({ statements: [] }),
    emit: async (_name, _data, options) => {
      attempts.push([options.key, sqlite.isTransaction])
      throw new Error("private delivery details")
    },
  })
  const options = { store, onEvent: (event: AuthEvent) => { callbacks.push(event.id) } }
  await recordSignUp(options)
  const { events } = await store.list()
  expect(events).toHaveLength(1)
  const id = events[0]!.id
  expect(attempts).toEqual([[id, true], [id, false], [id, false]])
  expect(warn.mock.calls).toEqual([["[vitehub] AUTH_EVENT_HUB_EMIT_FAILED: Could not save an auth event for the app listeners."]])
  sqlite.exec("DROP TABLE vitehub_auth_events")
  await recordSignUp(options)
  expect(callbacks).toEqual([id])
  expect(attempts).toHaveLength(3)
  expect(warn).toHaveBeenLastCalledWith("[vitehub] AUTH_EVENT_WRITE_FAILED: Could not record an auth event.")
})
