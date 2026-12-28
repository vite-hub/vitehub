import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { loadDatabaseTableNames } from "../src/internal/schema-tables.ts"
import { tempDir, testDir } from "./support/temp.ts"

const drizzle = vi.hoisted(() => ({ failures: 1 }))

vi.mock("drizzle-orm/sqlite-core", async (importOriginal) => {
  if (drizzle.failures > 0) {
    drizzle.failures--
    throw new Error("transient Drizzle import failure")
  }
  return await importOriginal()
})

describe("Database schema loading", () => {
  it("loads Drizzle again after a failed load", async () => {
    const rootDir = await tempDir(".schema-tables-retry-", testDir)
    const handler = join(rootDir, "config.ts")
    await writeFile(handler, "export default { schema: {} }\n")

    await expect(loadDatabaseTableNames(handler)).rejects.toThrow("could not load")
    await expect(loadDatabaseTableNames(handler)).resolves.toEqual([])
  })
})
