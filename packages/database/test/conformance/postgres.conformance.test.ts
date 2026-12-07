import { describe } from "vitest"

import { defineDatabase } from "../../src/definition.ts"
import { postgresDatabaseCapabilities } from "../../src/runtime/capabilities.ts"
import { closePostgresClients } from "../../src/runtime/postgres-database.ts"
import { createPostgresDatabase } from "../../src/runtime/postgres.ts"
import { postgresRelations, postgresSchema } from "./host.ts"
import { defineDatabaseConformanceSuite } from "./spec.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL

describe.skipIf(!url)("postgres", () => {
  const definition = defineDatabase({ connection: { url }, dialect: "postgresql", relations: postgresRelations, schema: postgresSchema })
  defineDatabaseConformanceSuite({
    capabilities: postgresDatabaseCapabilities,
    db: createPostgresDatabase(definition, { binding: "DB" }),
    dialect: "postgresql",
    name: "postgres",
    async setup() {},
    async teardown() {
      await closePostgresClients()
    },
  })
})
