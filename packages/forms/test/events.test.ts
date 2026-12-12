import { createClient } from "@libsql/client"
import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import * as v from "valibot"
import { afterEach, expect, it, vi } from "vitest"

import { createDrizzleSqliteAdapter } from "../../database/src/runtime/drizzle-adapter.ts"
import { createEvents, installEventListeners, installEventsSeam, on } from "../../database/src/runtime/events.ts"
import { createLibsqlDrizzle } from "../../database/src/runtime/libsql-drizzle.ts"
import { createOutbox } from "../../database/src/runtime/outbox.ts"
import { createDrizzleFormsStore, formsTables } from "../src/database.ts"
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
  { driver: "batch", status: 201, rows: 1 },
  { driver: "transaction", status: 500, rows: 0 },
])("only rolls back a submission when the event is in the same transaction ($driver)", async ({ driver, status, rows }) => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${formsTables.join(";\n")};`)
  const db = drizzle({ client })
  const forms = createDrizzleFormsStore(driver === "batch" ? db : new Proxy(db, {
    get: (target, key, receiver) => key === "batch" ? undefined : Reflect.get(target, key, receiver),
  }))
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  installHubEventEmitter({
    ownsDatabase: () => true,
    listens: () => true,
    emit: async () => { throw new Error("event store unavailable") },
    stage: async () => { throw new Error("a conditional write cannot stage an event") },
  })
  const response = await post(defineForm({ schema }), "private words", { store: forms })
  expect(response.status).toBe(status)
  expect(await forms.list()).toHaveLength(rows)
  if (driver === "batch") expect(warn).toHaveBeenCalledWith(expect.stringContaining("forms.submit"))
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
