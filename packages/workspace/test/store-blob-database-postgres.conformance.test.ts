import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterEach } from "vitest"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { blobDatabaseStoreCapabilities } from "../src/core/capabilities.ts"
import { defineStoreConformance } from "./store-conformance.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const cleanup: Array<() => Promise<void> | void> = []

const migration = [
  "CREATE TABLE workspace_history_workspaces (workspace text PRIMARY KEY, deleted boolean NOT NULL DEFAULT false)",
  "CREATE TABLE workspace_history_refs (workspace text NOT NULL, ref text NOT NULL, head text, sequence integer NOT NULL DEFAULT 0, PRIMARY KEY (workspace, ref))",
  "CREATE TABLE workspace_history_revisions (workspace text NOT NULL, id text NOT NULL, ref text NOT NULL, parent_id text, sequence integer NOT NULL, created_at text NOT NULL, message text, metadata json, files integer NOT NULL, bytes bigint NOT NULL, entries json NOT NULL, file_index jsonb NOT NULL, committed boolean NOT NULL DEFAULT false, PRIMARY KEY (workspace, id))",
  "CREATE INDEX workspace_history_timeline ON workspace_history_revisions (workspace, ref, committed, sequence)",
  "CREATE TABLE workspace_history_objects (workspace text NOT NULL, digest text NOT NULL, size bigint NOT NULL, PRIMARY KEY (workspace, digest))",
  "CREATE TABLE workspace_history_metadata (workspace text NOT NULL, key text NOT NULL, value json NOT NULL, PRIMARY KEY (workspace, key))",
]

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

defineStoreConformance({
  title: "blob-database Workspace Store conformance on postgres (skipped without VITEHUB_TEST_POSTGRES_URL)",
  capabilities: blobDatabaseStoreCapabilities,
  skip: !url,
  create: async () => {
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
    const root = await mkdtemp(join(tmpdir(), "vitehub-store-blob-database-pg-"))
    cleanup.push(() => rm(root, { force: true, recursive: true }))
    return createBlobDatabaseWorkspaceStore({ blob: createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") })), database, workspace: "conformance" })
  },
})
