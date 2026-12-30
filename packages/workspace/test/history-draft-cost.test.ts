import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, expect, it, vi } from "vitest"

import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"

const cleanup: Array<() => Promise<void> | void> = []
const migration = await readFile(new URL("fixtures/history.sql", import.meta.url), "utf8")

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function setup() {
  await mkdir(join(homedir(), ".cache/fleet/tmp"), { recursive: true })
  const root = await mkdtemp(join(homedir(), ".cache/fleet/tmp/workspace-draft-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
  cleanup.push(() => client.close())
  const database = drizzle({ client })
  for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
  const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
  return { blob, open: () => createBlobDatabaseWorkspaceStore({ blob, database, workspace: "meetups" }) }
}

const files = Object.fromEntries(Array.from({ length: 70 }, (_, index) => {
  const path = `docs/${String(index).padStart(3, "0")}.md`
  return [path, { path, content: `Page ${index}`, metadata: { index } }]
}))

it("downloads the files of a new draft at the same time", async () => {
  const { blob, open } = await setup()
  await open().history.commit({ ifHead: null, files })
  const get = blob.get.bind(blob)
  let active = 0
  let peak = 0
  const gets = vi.spyOn(blob, "get").mockImplementation(async (...args) => {
    peak = Math.max(peak, ++active)
    try { return await get(...args) }
    finally { active-- }
  })

  const reader = open()
  expect(await reader.readFile("docs/069.md")).toMatchObject({ content: new TextEncoder().encode("Page 69"), metadata: { index: 69 } })
  expect(await reader.list("docs")).toHaveLength(70)
  expect(gets).toHaveBeenCalledTimes(70)
  expect(peak).toBe(16)
}, 30_000)

it("downloads only the files that changed since the last draft", async () => {
  const { blob, open } = await setup()
  const store = open()
  await store.history.commit({ ifHead: null, files })
  await store.writeFile("docs/000.md", { path: "docs/000.md", content: "Edited" })
  const gets = vi.spyOn(blob, "get")
  await store.snapshot()

  expect(await store.readFile("docs/000.md")).toMatchObject({ content: new TextEncoder().encode("Edited") })
  expect(await store.readFile("docs/001.md")).toMatchObject({ content: new TextEncoder().encode("Page 1"), metadata: { index: 1 } })
  expect(gets).toHaveBeenCalledTimes(0)

  const head = await store.history.head()
  await open().history.commit({ ifHead: head!.id, changes: { put: { "docs/001.md": { path: "docs/001.md", content: "From another server" } }, delete: ["docs/002.md"] } })
  expect(await store.readFile("docs/001.md")).toMatchObject({ content: new TextEncoder().encode("From another server") })
  expect(await store.readFile("docs/002.md")).toBeUndefined()
  expect(await store.readFile("docs/003.md")).toMatchObject({ content: new TextEncoder().encode("Page 3") })
  expect(gets).toHaveBeenCalledTimes(1)
}, 30_000)
