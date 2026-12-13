import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import * as v from "valibot"
import { afterEach, expect, it, vi } from "vitest"

import { createDrizzleSqliteAdapter } from "../../database/src/runtime/drizzle-adapter.ts"
import { createEvents, installEventListeners, installEventsSeam, on } from "../../database/src/runtime/events.ts"
import { createLibsqlDrizzle } from "../../database/src/runtime/libsql-drizzle.ts"
import { createOutbox } from "../../database/src/runtime/outbox.ts"
import { withPostgresBatch } from "../../database/src/runtime/postgres-batch.ts"
import { trackPostgresTransactionScopes } from "../../database/src/runtime/postgres-transaction.ts"
import { createDrizzleFormsStore, formsPostgresTables, formsTables } from "../src/database.ts"
import { defineForm, handleFormRequest } from "../src/index.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { FormDefinition } from "../src/index.ts"

const calls: { name: string, data: unknown, key: string | undefined, staged: boolean }[] = []

function listen() {
  installHubEventEmitter({
    listens: () => true,
    emit: async (name, data, options) => { calls.push({ name, data, key: options.key, staged: false }) },
    stage: async (name, data, options) => { calls.push({ name, data, key: options.key, staged: true }); return { statements: [] } },
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  installEventListeners({})
  installHubEventEmitter(undefined)
  calls.length = 0
})

async function store() {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${formsTables.join(";\n")};`)
  return createDrizzleFormsStore(drizzle({ client }))
}

const schema = v.object({ message: v.pipe(v.string(), v.minLength(1)) })
const post = <Schema extends StandardSchemaV1>(definition: FormDefinition<Schema>, message: string, services: Parameters<typeof handleFormRequest>[3]) =>
  handleFormRequest("contact", definition, new Request("https://site.test/f", { method: "POST", headers: { "content-type": "application/json", origin: "https://site.test" }, body: JSON.stringify({ message }) }), services)

it("saves one forms.submit event with ids only for a stored submission", async () => {
  listen()
  const forms = await store()
  const response = await post(defineForm({ schema }), "private words", { store: forms })
  const { id } = await response.json() as { id: string }
  expect(calls).toEqual([{ name: "forms.submit", data: { form: "contact", submission: id }, key: id, staged: false }])
})

it.each([
  { driver: "external", status: 201, rows: 1 },
  { driver: "batch", status: 500, rows: 0 },
  { driver: "transaction", status: 500, rows: 0 },
])("only rolls back a submission when the event is part of the same write ($driver)", async ({ driver, status, rows }) => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${formsTables.join(";\n")};`)
  const db = drizzle({ client })
  const forms = createDrizzleFormsStore(driver !== "transaction" ? db : new Proxy(db, {
    get: (target, key, receiver) => key === "batch" ? undefined : Reflect.get(target, key, receiver),
  }))
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  installHubEventEmitter({
    ownsDatabase: () => driver !== "external",
    listens: () => true,
    emit: async () => { throw new Error("event store unavailable") },
    stage: async () => { throw new Error("event store unavailable") },
  })
  const response = await post(defineForm({ schema }), "private words", { store: forms })
  expect(response.status).toBe(status)
  expect(await forms.list()).toHaveLength(rows)
  if (driver === "external") expect(warn).toHaveBeenCalledWith(expect.stringContaining("forms.submit"))
  else expect(warn).not.toHaveBeenCalled()
  client.close()
})

it("does not save an outbox event for a conflict without an earlier event marker", async () => {
  const db = createDrizzleSqliteAdapter({ connection: { url: ":memory:" }, name: "default" }, {}, { libsql: { createClient, drizzle: createLibsqlDrizzle }, missingConnection: "a URL", requireRemoteUrl: false })
  for (const statement of formsTables) await db.run(sql.raw(statement))
  const forms = createDrizzleFormsStore(db)
  const submission = { id: crypto.randomUUID(), form: "contact", data: {}, page: null, anchor: null, user: null, status: "open" as const, createdAt: 1, updatedAt: 1 }
  expect(await forms.insert(submission)).toBe(true)
  const seen: unknown[] = []
  installEventListeners({ submit: on("forms.submit", event => { seen.push(event.data) }) })
  const events = createEvents(db, createOutbox(db))
  installEventsSeam(() => events, database => database === db)
  expect(await forms.insert({ ...submission, form: "quote" })).toBe(false)
  expect(await events.deliveries()).toEqual([])
  const next = { ...submission, id: crypto.randomUUID() }
  expect(await forms.insert(next)).toBe(true)
  expect(seen).toEqual([{ form: "contact", submission: next.id }])
  await events.sweep({ now: Date.now() + 8 * 86_400_000 })
  expect(await forms.insert(next)).toBe(false)
  expect(await events.deliveries()).toEqual([])
})

it("recovers committed submissions without a second write after the batch", async () => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${formsTables.join(";\n")};`)
  const db = drizzle({ client })
  const forms = createDrizzleFormsStore(db)
  const submission = { id: "plain", form: "contact", data: { message: "private" }, page: null, anchor: null, user: null, status: "open" as const, createdAt: 1, updatedAt: 1 }
  const seen: string[] = []
  installEventListeners({ submit: on("forms.submit", event => { seen.push(event.data.submission) }) })
  const events = createEvents(db, createOutbox(db))
  installEventsSeam(() => events, database => database === db)
  const emit = vi.spyOn(events, "emit").mockRejectedValue(new Error("no post-commit write"))
  expect(await forms.insert(submission)).toBe(true)
  expect(await forms.insertWith({ ...submission, id: "reserved" }, async () => true)).toBe(true)
  expect(await forms.insertWith({ ...submission, id: "cancelled" }, async () => false)).toBe(false)
  for (const action of ["release", "commit"] as const) {
    expect(await forms.insertWith({ ...submission, id: action }, async () => {
      const [reservation] = await forms.reservations.list()
      const result = await forms.reservations.resolve(action, { expectedRevision: reservation!.revision, action })
      expect(result).toMatchObject({ resolved: true, action })
      return true
    })).toBe(false)
  }
  expect(emit).not.toHaveBeenCalled()
  expect(seen).toEqual([])
  const restarted = createEvents(db, createOutbox(db))
  expect(await restarted.sweep()).toMatchObject({ sent: 3 })
  expect(seen.sort()).toEqual(["commit", "plain", "reserved"])
  expect(await restarted.sweep()).toMatchObject({ sent: 0 })
  client.close()
})

it("commits submissions and their events in one transaction on Postgres with batch()", async () => {
  const client = new PGlite()
  try {
    await client.exec(`${formsPostgresTables.join(";\n")};`)
    const db = withPostgresBatch(drizzlePostgres({ client }))
    trackPostgresTransactionScopes(db)
    const forms = createDrizzleFormsStore(db)
    const events = createEvents(db, createOutbox(db))
    installEventListeners({ submit: on("forms.submit", () => {}) })
    installEventsSeam(() => events, database => database === db)
    const form = defineForm({ schema })
    expect((await post(form, "first", { store: forms })).status).toBe(201)
    expect(await events.deliveries({ state: "sent" })).toHaveLength(1)
    await client.exec("ALTER TABLE vitehub_outbox ADD CONSTRAINT reject_new_events CHECK (false) NOT VALID")
    expect((await post(form, "second", { store: forms })).status).toBe(500)
    expect(await forms.list()).toHaveLength(1)
  }
  finally {
    await client.close()
  }
})

it("saves no event for an invalid, rejected, or repeated submission", async () => {
  listen()
  const forms = await store()
  expect((await post(defineForm({ schema }), "", { store: forms })).status).toBe(400)
  expect((await post(defineForm({ schema, onSubmit: () => new Response("no", { status: 422 }) }), "x", { store: forms })).status).toBe(422)
  expect(calls).toEqual([])
})

it("saves the event of a reserved submission only when it is committed", async () => {
  listen()
  const forms = await store()
  const submission = { id: crypto.randomUUID(), form: "contact", data: { message: "x" }, page: null, anchor: null, user: null, status: "open" as const, createdAt: 1, updatedAt: 1 }
  expect(await forms.insertWith(submission, async () => false)).toBe(false)
  expect(calls).toEqual([])
  expect(await forms.insertWith({ ...submission, id: crypto.randomUUID() }, async () => true)).toBe(true)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ name: "forms.submit", staged: false })
})
