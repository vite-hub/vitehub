import { describe } from "vitest"

import { defineDatabase } from "@vite-hub/database"
import { createPostgresDatabase } from "../../../database/src/runtime/postgres.ts"

import { postgresQueueCapabilities } from "../../src/capabilities.ts"
import { closePostgresQueues, createPostgresQueueRuntimeClient, startPostgresQueue } from "../../src/internal/runtime/postgres-client.ts"
import { getQueueRuntimeJobStore, setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../../src/internal/runtime/state.ts"
import { namedQueueHandle } from "../../src/runtime/client.ts"
import { defineQueueConformanceSuite } from "./spec.ts"

import type postgres from "postgres"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const definition = defineDatabase({ connection: { url: { kind: "env-variable", source: { kind: "env", name: "VITEHUB_TEST_POSTGRES_URL" } } }, dialect: "postgresql", schema: {} })
const db = url ? createPostgresDatabase(definition, { binding: "DB" }) : undefined

describe.skipIf(!db)("postgres", () => {
  const database = db!
  defineQueueConformanceSuite({
    behavior: { enqueuedAt: true, repeatedKey: "duplicate", stableId: true },
    capabilities: postgresQueueCapabilities,
    async deliver() {},
    name: "postgres",
    queue: name => namedQueueHandle(name),
    async setup(definitions) {
      const config = { database: "default", driver: "postgres" } as const
      setQueueRuntimeConfig(config, createPostgresQueueRuntimeClient)
      setQueueRuntimeRegistry(Object.fromEntries(Object.entries(definitions).map(([name, queue]) => [name, async () => ({ default: queue })])))
      startPostgresQueue(config, async () => ({ default: { db: database } }))
      const store = await getQueueRuntimeJobStore()
      for (const name of Object.keys(definitions)) await store?.clear({ queue: name })
    },
    async teardown() {
      await closePostgresQueues()
      setQueueRuntimeConfig(undefined)
      setQueueRuntimeRegistry(undefined)
      await (database.$client as postgres.Sql).end()
    },
    transaction: async use => await database.transaction(async transaction => await use(transaction)),
  })
})
