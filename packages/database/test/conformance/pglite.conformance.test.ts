import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { defineDatabase } from "../../src/definition.ts"
import { pgliteDatabaseCapabilities } from "../../src/runtime/capabilities.ts"
import { withDevPglite } from "../../src/runtime/pglite.ts"
import { createPostgresDatabase } from "../../src/runtime/postgres.ts"
import { postgresRelations, postgresSchema } from "./host.ts"
import { defineDatabaseConformanceSuite } from "./spec.ts"

const directory = await mkdtemp(join(tmpdir(), "vitehub-database-conformance-"))
const definition = defineDatabase({ dialect: "postgresql", driver: "pglite", relations: postgresRelations, schema: postgresSchema })
const db = withDevPglite(createPostgresDatabase)(definition, { binding: "DB" }, { dataDir: join(directory, "pglite"), migrationsDir: join(directory, "migrations") })

defineDatabaseConformanceSuite({
  capabilities: pgliteDatabaseCapabilities,
  db,
  dialect: "postgresql",
  name: "pglite",
  async setup() {},
  async teardown() {
    const client: unknown = Reflect.get(db, "$client")
    if (typeof client === "object" && client !== null && "close" in client && typeof client.close === "function") await client.close()
    await rm(directory, { force: true, recursive: true })
  },
})
