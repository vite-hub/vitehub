import { describe } from "vitest"

import { libsqlDatabaseCapabilities } from "../../src/runtime/capabilities.ts"
import { createHostedDrizzleDb } from "../../src/runtime/hosted.ts"
import { sqliteRelations } from "./host.ts"
import { defineDatabaseConformanceSuite } from "./spec.ts"

import type { SqliteConformanceDatabase } from "./host.ts"

const url = process.env.VITEHUB_TEST_LIBSQL_URL

describe.skipIf(!url)("libsql", () => {
  const db = createHostedDrizzleDb({ connection: { url }, dialect: "sqlite", generatedSchemaFile: "", migrationsDir: "", mode: "default", name: "default", orm: "drizzle" }, sqliteRelations) as unknown as SqliteConformanceDatabase
  defineDatabaseConformanceSuite({
    capabilities: libsqlDatabaseCapabilities,
    db,
    dialect: "sqlite",
    name: "libsql",
    async setup() {},
    async teardown() {},
  })
})
