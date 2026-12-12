import { createClient } from "@libsql/client"
import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, expect, it } from "vitest"

import { commentsTables } from "../src/database.ts"
import { createCommentsStore } from "../src/operations-core/store.ts"

const calls: { name: string, data: unknown, key: string | undefined, staged: boolean }[] = []

afterEach(() => {
  installHubEventEmitter(undefined)
  calls.length = 0
})

async function open() {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${commentsTables.join(";\n")};`)
  installHubEventEmitter({
    listens: () => true,
    emit: async (name, data, options) => { calls.push({ name, data, key: options.key, staged: false }) },
    stage: async (name, data, options) => { calls.push({ name, data, key: options.key, staged: true }); return { statements: [] } },
  })
  return createCommentsStore(drizzle({ client }))
}

const author = { id: "u1" }
const message = (id: string) => ({ attachments: [], author, body: "private text", id, mentions: [], now: Date.now() })

it("saves a comments.comment event for a new thread and for a reply, with ids only", async () => {
  const store = await open()
  await store.createThread({ ...message("m1"), anchor: { kind: "page" }, scope: "page:/a", subject: { kind: "page", id: "/a" }, threadId: "t1" })
  await store.addMessage("t1", message("m2"))
  expect(calls).toEqual([
    { name: "comments.comment", data: { thread: "t1", message: "m1" }, key: "m1", staged: true },
    { name: "comments.comment", data: { thread: "t1", message: "m2" }, key: "m2", staged: false },
  ])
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
