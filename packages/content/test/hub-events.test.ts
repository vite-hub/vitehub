import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import * as v from "valibot"
import { afterEach, expect, it } from "vitest"

import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDrizzleSqliteAdapter } from "../../database/src/runtime/drizzle-adapter.ts"
import { createEvents, installEventListeners, installEventsSeam, on } from "../../database/src/runtime/events.ts"
import { createLibsqlDrizzle } from "../../database/src/runtime/libsql-drizzle.ts"
import { createOutbox } from "../../database/src/runtime/outbox.ts"
import { documents } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { publishedDocuments } from "../src/publish-event.ts"

const migration = await readFile(new URL("../../workspace/test/fixtures/history.sql", import.meta.url), "utf8")
const cleanup: Array<() => Promise<void> | void> = []
const emitted: { name: string, data: unknown }[] = []

afterEach(async () => {
  installEventListeners({})
  installHubEventEmitter(undefined)
  emitted.length = 0
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function setup(tenants?: true) {
  installHubEventEmitter({
    listens: () => true,
    emit: async (name, data) => { emitted.push({ name, data }) },
    stage: async () => ({ statements: [] }),
  })
  const root = await mkdtemp(join(tmpdir(), "vitehub-content-events-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
  cleanup.push(() => client.close())
  const database = drizzle({ client })
  for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
  const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
  registerWorkspace("events-site", { store: createBlobDatabaseWorkspaceStore({ blob, database, workspace: "events-site" }) })
  const content = defineContent({ workspace: "events-site", ...(tenants ? { tenants } : {}), collections: { posts: documents({ path: "posts/**/*.md", fields: { title: v.string() } }) }, logger: false })
  cleanup.push(() => content.dispose())
  return content
}

it("notifies only the changed ref, once per revision, until the listener stops", async () => {
  const content = await setup()
  const posts = content.collection("posts")
  const drafts: string[] = []
  const published: string[] = []
  const stop = content.onChange("draft", id => drafts.push(id))
  content.onChange("published", id => published.push(id))
  const input = { data: { title: "First" }, body: "First.\n" }
  const first = await posts.save("first", input)
  await posts.save("first", input)
  expect(drafts).toEqual([first.revision])
  expect(published).toEqual([])
  await expect(content.publish({ ifHead: "0".repeat(64) })).rejects.toThrow()
  expect(published).toEqual([])
  const live = await content.publish()
  await content.publish()
  expect(published).toEqual([live.revision!.id])
  await posts.remove("first")
  expect(drafts).toEqual([first.revision, await content.head("draft")])
  expect(published).toHaveLength(1)
  stop()
  await posts.save("second", input)
  expect(drafts).toHaveLength(2)
  await content.publish()
  expect(published).toEqual([live.revision!.id, await content.head("published")])
})

it("emits content.publish once for each published document and nothing for a draft or an empty publish", async () => {
  const content = await setup()
  await content.collection("posts").save("first", { data: { title: "Private title" }, body: "Secret draft.\n" })
  expect(emitted).toEqual([])
  await content.publish()
  await content.publish()
  expect(emitted).toEqual([{ name: "content.publish", data: { path: "posts/first.md", tenant: null, collection: "posts", id: "first" } }])
})

it("names the tenant, collection, and id of each document a tenant publishes", async () => {
  const content = await setup(true)
  await content.tenant("acme").collection("posts").save("nested/first", { data: { title: "In acme" }, body: "x\n" })
  await content.tenant("acme").publish()
  expect(emitted).toEqual([{ name: "content.publish", data: { path: "posts/nested/first.md", tenant: "acme", collection: "posts", id: "nested/first" } }])
})

it("emits nothing for a publish that conflicts", async () => {
  const content = await setup()
  await content.collection("posts").save("first", { data: { title: "A" }, body: "x\n" })
  await expect(content.publish({ ifHead: "0".repeat(64) })).rejects.toThrow()
  expect(emitted).toEqual([])
})

it("lets a content.publish listener save a draft before publish returns", async () => {
  const content = await setup()
  const posts = content.collection("posts")
  await posts.save("first", { data: { title: "First" }, body: "First.\n" })
  const db = createDrizzleSqliteAdapter({ connection: { url: ":memory:" }, name: "default" }, {}, { libsql: { createClient, drizzle: createLibsqlDrizzle }, missingConnection: "a URL", requireRemoteUrl: false })
  let saved = false
  installEventListeners({ draft: on("content.publish", async () => {
    await posts.save("second", { data: { title: "Second" }, body: "Second.\n" })
    saved = true
  }) })
  const events = createEvents(db, createOutbox(db), { listenerTimeoutMs: 1000 })
  installEventsSeam(() => events)
  await content.publish()
  expect(saved).toBe(true)
})

it("saves all committed paths when onPublish throws and a save loses its acknowledgement", async () => {
  const db = createDrizzleSqliteAdapter({ connection: { url: ":memory:" }, name: "default" }, {}, { libsql: { createClient, drizzle: createLibsqlDrizzle }, missingConnection: "a URL", requireRemoteUrl: false })
  const events = createEvents(db, createOutbox(db))
  const paths: string[] = []
  const keys: (string | undefined)[] = []
  installEventListeners({ publish: on("content.publish", ({ data }) => { paths.push(data.path) }) })
  installHubEventEmitter({
    listens: () => true,
    async emit(name, data, options) {
      keys.push(options.key)
      await events.emit(name, data, options)
      if (keys.length === 1) throw new Error("lost acknowledgement")
    },
    stage: events.stage,
  })
  const failure = new Error("refresh failed")
  await expect(publishedDocuments([() => { throw failure }], {
    revision: { id: "rev", ref: "published", parentId: null, createdAt: new Date() },
    documents: [{ id: "first", collection: "posts", change: "add" }, { id: "second", collection: "posts", change: "delete" }],
  }, document => `posts/${document.id}.md`, null)).rejects.toBe(failure)
  expect(keys).toEqual(["rev:posts/first.md", "rev:posts/first.md", "rev:posts/second.md"])
  expect(paths).toEqual(["posts/first.md", "posts/second.md"])
  expect(await events.deliveries()).toHaveLength(2)
})
