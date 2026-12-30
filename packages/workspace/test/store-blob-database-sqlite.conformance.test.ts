import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach } from "vitest"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { blobDatabaseStoreCapabilities } from "../src/core/capabilities.ts"
import { defineStoreConformance } from "./store-conformance.ts"
import { tempDir } from "./support/temp.ts"

const migration = await readFile(new URL("fixtures/history.sql", import.meta.url), "utf8")
const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

defineStoreConformance({
  title: "blob-database Workspace Store conformance on sqlite",
  capabilities: blobDatabaseStoreCapabilities,
  create: async () => {
    const root = await tempDir("vitehub-store-blob-database-")
    const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
    cleanup.push(() => client.close())
    const database = drizzle({ client })
    for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
    return createBlobDatabaseWorkspaceStore({ blob: createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") })), database, workspace: "conformance" })
  },
})
