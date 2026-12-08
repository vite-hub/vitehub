import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { afterAll, afterEach, beforeAll } from "vitest"

import { setBlobRuntimeConfig } from "@vite-hub/blob/runtime/state"

import { blobDatabaseStoreCapabilities } from "../src/core/capabilities.ts"
import { installHostedDatabaseWorkspaceStore } from "../src/hosted-database.ts"
import { setWorkspaceHostedStoreLoader } from "../src/runtime/hosted-store-loader.ts"
import { defineStoreConformance } from "./store-conformance.ts"

const sharedDatabasesKey = Symbol.for("vitehub.database.runtime")

const migration = await readFile(new URL("fixtures/history.sql", import.meta.url), "utf8")
const cleanup: Array<() => Promise<void> | void> = []

beforeAll(() => {
  installHostedDatabaseWorkspaceStore()
})

afterAll(() => {
  setWorkspaceHostedStoreLoader(undefined)
  setBlobRuntimeConfig(undefined)
  Reflect.deleteProperty(globalThis, sharedDatabasesKey)
})

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

defineStoreConformance({
  title: "store: { driver: \"database\" } Workspace Store conformance on sqlite",
  capabilities: blobDatabaseStoreCapabilities,
  create: async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-store-database-driver-"))
    cleanup.push(() => rm(root, { force: true, recursive: true }))
    const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
    cleanup.push(() => client.close())
    const database = drizzle({ client })
    for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
    Reflect.set(globalThis, sharedDatabasesKey, () => ({ configured: new Set(["history"]), databases: { history: { db: database } } }))
    const store = { driver: "fs", base: join(root, "objects") } as const
    setBlobRuntimeConfig({ store, stores: { default: store, history: store } })
    return { driver: "database", blob: "history", database: "history" }
  },
})
