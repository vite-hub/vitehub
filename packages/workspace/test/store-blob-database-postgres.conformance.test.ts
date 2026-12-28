import { randomUUID } from "node:crypto"
import { join } from "node:path"

import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterEach, describe, expect, it } from "vitest"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { blobDatabaseStoreCapabilities } from "../src/core/capabilities.ts"
import { defineStoreConformance } from "./store-conformance.ts"
import { tempDir } from "./support/temp.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const cleanup: Array<() => Promise<void> | void> = []

const migration = [
  "CREATE TABLE workspace_history_workspaces (workspace text PRIMARY KEY, deleted boolean NOT NULL DEFAULT false)",
  "CREATE TABLE workspace_history_refs (workspace text NOT NULL, ref text NOT NULL, head text, sequence integer NOT NULL DEFAULT 0, PRIMARY KEY (workspace, ref))",
  "CREATE TABLE workspace_history_revisions (workspace text NOT NULL, id text NOT NULL, ref text NOT NULL, parent_id text, sequence integer NOT NULL, created_at text NOT NULL, message text, metadata json, files integer NOT NULL, bytes bigint NOT NULL, entries json NOT NULL, file_index jsonb NOT NULL, committed boolean NOT NULL DEFAULT false, PRIMARY KEY (workspace, id))",
  "CREATE INDEX workspace_history_timeline ON workspace_history_revisions (workspace, ref, committed, sequence)",
  "CREATE TABLE workspace_history_objects (workspace text NOT NULL, digest text NOT NULL, size bigint NOT NULL, PRIMARY KEY (workspace, digest))",
  "CREATE INDEX workspace_history_objects_live_digest ON workspace_history_objects (workspace, left(digest, 64)) WHERE size >= 0",
  "CREATE INDEX workspace_history_objects_marked ON workspace_history_objects (workspace, digest) WHERE size < 0",
  "CREATE TABLE workspace_history_metadata (workspace text NOT NULL, key text NOT NULL, value json NOT NULL, PRIMARY KEY (workspace, key))",
  "CREATE TABLE workspace_history_partitions (parent text NOT NULL, partition text NOT NULL, workspace text NOT NULL UNIQUE, PRIMARY KEY (parent, partition))",
]

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function createStore() {
  const schema = `workspace_conformance_${randomUUID().replaceAll("-", "")}`
  const admin = postgres(url!, { max: 1 })
  await admin.unsafe(`CREATE SCHEMA ${schema}`)
  cleanup.push(async () => {
    await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`)
    await admin.end()
  })
  const client = postgres(url!, { max: 4, connection: { search_path: schema } })
  cleanup.push(() => client.end())
  const database = drizzle({ client })
  for (const statement of migration) await database.execute(sql.raw(statement))
  const root = await tempDir("vitehub-store-blob-database-pg-")
  return createBlobDatabaseWorkspaceStore({ blob: createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") })), database, workspace: "conformance" })
}

defineStoreConformance({
  title: "blob-database Workspace Store conformance on postgres (skipped without VITEHUB_TEST_POSTGRES_URL)",
  capabilities: blobDatabaseStoreCapabilities,
  skip: !url,
  create: createStore,
})

describe.skipIf(!url)("blob-database Workspace partitions on postgres", () => {
  it("claims partitions on the first commit and lists them by ref", async () => {
    const store = await createStore()
    const partitions = store.partitions!
    expect(await partitions.open("a").history.head()).toBeNull()
    expect(await partitions.list()).toEqual([])

    await partitions.open("b").history.commit({ ref: "draft", ifHead: null, files: { "a.md": { path: "a.md", content: "b" } } })
    await partitions.open("a").history.commit({ ref: "schedules", ifHead: null, files: { "a.md": { path: "a.md", content: "a" } } })

    expect(await partitions.list()).toEqual(["a", "b"])
    expect(await partitions.list({ ref: "schedules" })).toEqual(["a"])
    await partitions.delete("a")
    expect(await partitions.list()).toEqual(["b"])
  })

  it("deletes the partitions with their Workspace and refuses new ones", async () => {
    const store = await createStore()
    const partitions = store.partitions!
    await partitions.open("a").history.commit({ ifHead: null, files: { "a.md": { path: "a.md", content: "a" } } })
    await store.history.commit({ ifHead: null, files: { "a.md": { path: "a.md", content: "base" } } })

    await store.delete()

    expect(await partitions.list()).toEqual([])
    await expect(partitions.open("b").history.commit({ ifHead: null, files: { "a.md": { path: "a.md", content: "b" } } })).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })
  })
})
