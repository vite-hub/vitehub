import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { sqliteDatabaseCapabilities } from "../../src/runtime/capabilities.ts"
import { createDrizzleSqliteAdapter } from "../../src/runtime/drizzle-adapter.ts"
import { localLibsql } from "../../src/runtime/local-client.ts"
import { sqliteRelations } from "./host.ts"
import { defineDatabaseConformanceSuite } from "./spec.ts"

import type { sqliteSchema } from "./host.ts"

const directory = await mkdtemp(join(tmpdir(), "vitehub-database-conformance-"))
const db = createDrizzleSqliteAdapter<typeof sqliteSchema, typeof sqliteRelations>({ connection: { url: `file:${join(directory, "app.db")}` }, name: "default" }, sqliteRelations, {
  libsql: localLibsql,
  missingConnection: "a local SQLite file",
  requireRemoteUrl: false,
})

defineDatabaseConformanceSuite({
  capabilities: sqliteDatabaseCapabilities,
  db,
  dialect: "sqlite",
  name: "sqlite",
  async setup() {},
  async teardown() {
    await rm(directory, { force: true, recursive: true })
  },
})
