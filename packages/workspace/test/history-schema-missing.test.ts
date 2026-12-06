import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, describe, expect, it } from "vitest"

import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

describe("Blob + Database Store on SQLite without the history migration", () => {
  it("names the missing history schema", async () => {
    await mkdir(join(homedir(), ".cache/fleet/tmp"), { recursive: true })
    const root = await mkdtemp(join(homedir(), ".cache/fleet/tmp/workspace-schema-missing-"))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
    cleanup.push(() => client.close())
    const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
    const store = createBlobDatabaseWorkspaceStore({ blob, database: drizzle({ client }), workspace: "handbook" })

    await expect(store.history.head()).rejects.toMatchObject({
      code: "WORKSPACE_HISTORY_SCHEMA_MISSING",
      fix: expect.stringContaining("vitehub database generate"),
    })
    await expect(store.history.head()).rejects.toMatchObject({
      fix: expect.not.stringMatching(/add (it|the schema) to its Definition/i),
    })
  })
})
