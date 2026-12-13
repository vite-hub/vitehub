import { createClient } from "@libsql/client"
import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, expect, it, vi } from "vitest"

import { createDrizzleSqliteAdapter } from "../../database/src/runtime/drizzle-adapter.ts"
import { createEvents, installEventListeners, installEventsSeam, on } from "../../database/src/runtime/events.ts"
import { createLibsqlDrizzle } from "../../database/src/runtime/libsql-drizzle.ts"
import { createOutbox } from "../../database/src/runtime/outbox.ts"
import { commentsTables } from "../src/database.ts"
import { createCommentsStore } from "../src/operations-core/store.ts"

const calls: { name: string, data: unknown, key: string | undefined, staged: boolean }[] = []

afterEach(() => {
  vi.restoreAllMocks()
  installEventListeners({})
  installHubEventEmitter(undefined)
  calls.length = 0
})

async function open() {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${commentsTables.join(";\n")};`)
  const db = drizzle({ client })
  installHubEventEmitter({
    ownsDatabase: database => database === db,
    listens: () => true,
    emit: async (name, data, options) => { calls.push({ name, data, key: options.key, staged: false }) },
    stage: async (name, data, options) => { calls.push({ name, data, key: options.key, staged: true }); return { statements: [] } },
  })
  return createCommentsStore(db)
}

const author = { id: "u1" }
const message = (id: string) => ({ attachments: [], author, body: "private text", id, mentions: [], now: Date.now() })

it.each(["batch", "statements"])("keeps committed threads and replies when their event fails after %s", async (driver) => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${commentsTables.join(";\n")};`)
  const db = drizzle({ client })
  const store = createCommentsStore(driver === "batch" ? db : new Proxy(db, {
    get: (target, key, receiver) => key === "batch" || key === "transaction" ? undefined : Reflect.get(target, key, receiver),
  }))
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  installHubEventEmitter({
    listens: () => true,
    emit: async () => { throw new Error("event store unavailable") },
    stage: async () => { throw new Error("cannot stage on another Database") },
  })
  await store.createThread({ ...message("m1"), anchor: { kind: "page" }, scope: "page:/a", subject: { kind: "page", id: "/a" }, threadId: "t1" })
  await store.addMessage("t1", message("m2"))
  expect((await store.getById("t1"))?.messages.map(item => item.id)).toEqual(["m1", "m2"])
  expect(warn).toHaveBeenCalledTimes(2)
  client.close()
})

it("stores external comments before delivering through the Default Database", async () => {
  const store = await open()
  const db = createDrizzleSqliteAdapter({ connection: { url: ":memory:" }, name: "default" }, {}, { libsql: { createClient, drizzle: createLibsqlDrizzle }, missingConnection: "a URL", requireRemoteUrl: false })
  const seen: unknown[] = []
  installEventListeners({ comment: on("comments.comment", event => { seen.push(event.data) }) })
  const events = createEvents(db, createOutbox(db))
  installEventsSeam(() => events, database => database === db)
  await store.createThread({ ...message("m1"), anchor: { kind: "page" }, scope: "page:/a", subject: { kind: "page", id: "/a" }, threadId: "t1" })
  expect(seen).toEqual([{ thread: "t1", message: "m1" }])
})

it("saves a comments.comment event for a new thread and for a reply, with ids only", async () => {
  const store = await open()
  await store.createThread({ ...message("m1"), anchor: { kind: "page" }, scope: "page:/a", subject: { kind: "page", id: "/a" }, threadId: "t1" })
  await store.addMessage("t1", message("m2"))
  expect(calls).toEqual([
    { name: "comments.comment", data: { thread: "t1", message: "m1" }, key: "m1", staged: true },
    { name: "comments.comment", data: { thread: "t1", message: "m2" }, key: "m2", staged: true },
  ])
})

it("recovers a thread and its reply without a second write after the batch", async () => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${commentsTables.join(";\n")};`)
  const db = drizzle({ client })
  const store = createCommentsStore(db)
  const seen: string[] = []
  installEventListeners({ comment: on("comments.comment", event => { seen.push(event.data.message) }) })
  const events = createEvents(db, createOutbox(db))
  installEventsSeam(() => events, database => database === db)
  const emit = vi.spyOn(events, "emit").mockRejectedValue(new Error("no post-commit write"))
  await store.createThread({ ...message("m1"), anchor: { kind: "page" }, scope: "page:/a", subject: { kind: "page", id: "/a" }, threadId: "t1" })
  await store.addMessage("t1", message("m2"))
  await client.execute(`CREATE TRIGGER resolve_thread AFTER UPDATE OF updated_at ON vitehub_comment_threads
    BEGIN UPDATE vitehub_comment_threads SET status = 'resolved' WHERE id = NEW.id; END`)
  await expect(store.addMessage("t1", message("m3"))).rejects.toMatchObject({ code: "COMMENTS_R0016" })
  expect(emit).not.toHaveBeenCalled()
  expect(seen).toEqual([])
  const restarted = createEvents(db, createOutbox(db))
  expect(await restarted.sweep()).toMatchObject({ sent: 2 })
  expect(seen.sort()).toEqual(["m1", "m2"])
  await store.addMessage("t1", message("m3"), { allowResolved: true })
  expect(await restarted.sweep()).toMatchObject({ sent: 1 })
  expect(seen).toEqual(["m1", "m2", "m3"])
  await client.execute(`CREATE TRIGGER reject_event BEFORE INSERT ON vitehub_outbox
    BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END`)
  await expect(store.addMessage("t1", message("m4"), { allowResolved: true })).rejects.toThrow()
  expect((await store.getById("t1"))?.messages.map(item => item.id)).toEqual(["m1", "m2", "m3"])
  client.close()
})

it("saves no event for a reply that is rejected or a repeated message id", async () => {
  const store = await open()
  await store.createThread({ ...message("m1"), anchor: { kind: "page" }, scope: "page:/a", subject: { kind: "page", id: "/a" }, threadId: "t1" })
  calls.length = 0
  await expect(store.addMessage("t1", message("m1"))).rejects.toThrow()
  await store.setStatus("t1", "resolved", author, Date.now() + 5)
  await expect(store.addMessage("t1", message("m3"))).rejects.toThrow()
  expect(calls).toEqual([])
})
