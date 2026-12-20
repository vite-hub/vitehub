import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, expect, it } from "vitest"

import { custom, registerWorkspacePlugin } from "../src/index.ts"
import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { openWorkspaceFiles } from "../src/core/use.ts"
import { useWorkspace } from "../src/core/use-tools.ts"
import { sha256 } from "../src/core/path.ts"
import { peekCachedPartitionStore } from "../src/core/workspace-cache.ts"
import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"

import type { BlobStorage } from "@vite-hub/blob"

import type { WorkspaceDefinition } from "../src/core/types.ts"

const cleanup: Array<() => Promise<void> | void> = []
const migration = await readFile(new URL("fixtures/history.sql", import.meta.url), "utf8")

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const historyTables = ["workspaces", "refs", "revisions", "objects", "metadata", "partitions"]

async function setup(workspace = "content", options: { sources?: WorkspaceDefinition["sources"], blob?: (blob: BlobStorage) => BlobStorage, tables?: string[] } = {}) {
  await mkdir(join(homedir(), ".cache/fleet/tmp"), { recursive: true })
  const root = await mkdtemp(join(homedir(), ".cache/fleet/tmp/workspace-partitions-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
  cleanup.push(() => client.close())
  const database = drizzle({ client })
  const tables = options.tables ?? historyTables
  for (const statement of migration.split(";").filter(statement => statement.trim() && tables.some(table => new RegExp(`workspace_history_${table} ?\\(`).test(statement)))) await database.run(sql.raw(statement))
  const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
  const store = createBlobDatabaseWorkspaceStore({ blob: options.blob?.(blob) ?? blob, database, workspace })
  const definition: WorkspaceDefinition = { name: workspace, store, ...(options.sources ? { sources: options.sources } : {}) }
  const open = (partition?: string) => openWorkspaceFiles(workspace, { definition, mode: "write", ...(partition === undefined ? {} : { partition }) })
  const keys = async () => {
    const [error, page] = await blob.list({ prefix: "_vitehub/workspace-history/", limit: 1000 })
    if (error) throw error
    return page.items.map(item => item.pathname).sort()
  }
  const rows = async () => ({
    workspaces: await database.all<{ workspace: string }>(sql`select workspace from workspace_history_workspaces order by workspace`),
    partitions: await database.all<{ parent: string, partition: string, workspace: string }>(sql`select parent, partition, workspace from workspace_history_partitions order by partition`),
  })
  const counts = async () => Object.fromEntries(await Promise.all(tables.map(async table =>
    [table, (await database.all<{ count: number }>(sql.raw(`select count(*) as count from workspace_history_${table}`)))[0]!.count] as const)))
  return { blob, counts, database, definition, keys, open, rows, store }
}

it("keeps separate heads, files, and Blob keys for two partitions of one Workspace", async () => {
  const { keys, open } = await setup()
  const a = open("a")
  const b = open("b")

  const first = await a.history.commit({ ref: "draft", ifHead: null, files: { "post.md": "from a" } })
  const second = await b.history.commit({ ref: "draft", ifHead: null, files: { "post.md": "from b" } })

  expect(first.id).not.toBe(second.id)
  expect((await a.history.head({ ref: "draft" }))?.id).toBe(first.id)
  expect((await b.history.head({ ref: "draft" }))?.id).toBe(second.id)
  expect(await open().history.head({ ref: "draft" })).toBeNull()
  expect(await (await a.history.open(first.id)).readFile("post.md")).toBe("from a")
  expect(await (await b.history.open(second.id)).readFile("post.md")).toBe("from b")
  await expect(a.history.open(second.id)).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })

  await a.fs.writeFile("notes.md", "staged in a")
  await a.snapshot()
  expect(await a.fs.readFile("notes.md")).toBe("staged in a")
  await expect(b.fs.readFile("notes.md")).rejects.toThrow("does not exist")

  const parent = `_vitehub/workspace-history/${await sha256("content")}`
  const inA = `${parent}/partitions/${await sha256("a")}/sha256/`
  const inB = `${parent}/partitions/${await sha256("b")}/sha256/`
  const stored = await keys()
  expect(stored.filter(key => key.startsWith(inA))).toHaveLength(2)
  expect(stored.filter(key => key.startsWith(inB))).toHaveLength(1)
  expect(stored.every(key => key.startsWith(inA) || key.startsWith(inB))).toBe(true)
})

it("hashes the name and the partition as a pair", async () => {
  const { definition } = await setup()
  const other: WorkspaceDefinition = { ...definition, name: "content/a" }
  await openWorkspaceFiles("content", { definition, mode: "write", partition: "a/b" }).history.commit({ ifHead: null, files: { "a.md": "a/b" } })

  expect(await openWorkspaceFiles("content/a", { definition: other, mode: "write", partition: "b" }).history.head()).toBeNull()
})

it("adds no row when it reads a partition that has no content", async () => {
  const { open, rows } = await setup()
  await open().history.commit({ ifHead: null, files: { "a.md": "base" } })
  const before = await rows()
  const unknown = open("unknown")

  expect(await unknown.history.head({ ref: "draft" })).toBeNull()
  expect(await unknown.history.refs()).toEqual([])
  expect(await unknown.history.list()).toEqual({ revisions: [] })
  expect(await unknown.history.usage()).toEqual({ bytes: 0, objects: 0 })
  expect(await unknown.getMeta!("key")).toBeUndefined()
  expect(await unknown.fs.exists("a.md")).toBe(false)
  expect(await unknown.fs.list()).toEqual([])
  expect(await unknown.history.deleteRef({ ref: "draft" })).toBe(false)
  await open().deletePartition("unknown")

  expect(await rows()).toEqual(before)
})

it("calls the plugins of the Workspace name with the partition", async () => {
  const { open } = await setup()
  const partitions: Array<string | undefined> = []
  cleanup.push(registerWorkspacePlugin("content", { id: "test.partitions", hooks: { "write:validate": (input) => { partitions.push(input.partition) } } }))

  await open("a").history.commit({ ref: "draft", ifHead: null, files: { "a.md": "a" } })
  await open().history.commit({ ref: "draft", ifHead: null, files: { "a.md": "base" } })

  expect(partitions).toEqual(["a", undefined])
})

it("lists the partitions, with a ref filter, and purges one", async () => {
  const { definition, keys, open, rows } = await setup()
  await open("b").history.commit({ ref: "draft", ifHead: null, files: { "a.md": "b" } })
  await open("a").history.commit({ ref: "draft", ifHead: null, files: { "a.md": "a" } })
  await open("a").history.commit({ ref: "schedules", ifHead: null, files: { "due.json": "{}" } })

  expect(await open().listPartitions()).toEqual(["a", "b"])
  expect(await open().listPartitions({ ref: "schedules" })).toEqual(["a"])
  const [error, listed] = await useWorkspace("content", { definition, mode: "write", partition: "b" }).listPartitions()
  expect(error).toBeUndefined()
  expect(listed).toEqual(["a", "b"])

  await open().deletePartition("a")

  expect(await open().listPartitions()).toEqual(["b"])
  expect(await open().listPartitions({ ref: "schedules" })).toEqual([])
  const removed = `/partitions/${await sha256("a")}/`
  expect((await keys()).some(key => key.includes(removed))).toBe(false)
  expect(await open("a").history.head({ ref: "draft" })).toBeNull()
  await expect(open("a").history.commit({ ref: "draft", ifHead: null, files: { "a.md": "again" } })).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })
  expect((await rows()).partitions.map(row => row.partition)).toEqual(["a", "b"])
})

it("keeps the identity of a Workspace without a partition", async () => {
  const { keys, open, rows } = await setup()
  await open().history.commit({ ifHead: null, files: { "a.md": "base" } })

  const namespace = `_vitehub/workspace-history/${await sha256("content")}`
  expect(await rows()).toEqual({ workspaces: [{ workspace: namespace }], partitions: [] })
  expect(await keys()).toEqual([expect.stringMatching(new RegExp(`^${namespace}/sha256/${await sha256("base")}-`))])
})

it("refuses a partition that is not valid", async () => {
  const { open } = await setup()
  for (const partition of ["", "a//b", "../a", "a/./b", "A B", "a\0b", "x".repeat(129)]) {
    await expect(open(partition).history.head(), partition).rejects.toMatchObject({ code: "WORKSPACE_PARTITION_INVALID" })
  }
  await expect(open().deletePartition("../a")).rejects.toMatchObject({ code: "WORKSPACE_PARTITION_INVALID" })
})

it("answers WORKSPACE_PARTITION_UNSUPPORTED on the GitHub Store", async () => {
  const definition: WorkspaceDefinition = { name: "repo", store: { driver: "github", repo: "owner/repo", branch: "main", token: "test" } }
  const workspace = openWorkspaceFiles("repo", { definition, mode: "write", partition: "a" })

  expect((await openWorkspaceFiles("repo", { definition, mode: "write" }).capabilities()).partitions).toBe(false)
  await expect(workspace.history.head()).rejects.toMatchObject({ code: "WORKSPACE_PARTITION_UNSUPPORTED" })
  await expect(workspace.listPartitions()).rejects.toMatchObject({ code: "WORKSPACE_PARTITION_UNSUPPORTED" })
  const [error] = await useWorkspace("repo", { definition, mode: "write", partition: "a" }).fs.readFile("a.md")
  expect(error?.code).toBe("WORKSPACE_PARTITION_UNSUPPORTED")
})

for (const mode of ["read", "write"] as const) {
  for (const materialize of ["lazy", "startup"] as const) {
    it(`mounts no ${materialize} Source in a partition opened in ${mode} mode`, async () => {
      const { counts, definition } = await setup("content", { sources: { docs: custom({ materialize, files: [{ path: "a.md", content: "from the Source" }] }) } })
      const before = await counts()
      const workspace = mode === "write" ? openWorkspaceFiles("content", { definition, mode, partition: "ghost" }) : openWorkspaceFiles("content", { definition, mode, partition: "ghost" })

      await expect(workspace.fs.readFile("docs/a.md")).rejects.toThrow("does not exist")
      expect(await workspace.fs.list("", { recursive: true })).toEqual([])
      expect(await workspace.fs.glob("**")).toEqual([])
      expect(await workspace.fs.exists("docs/a.md")).toBe(false)
      await expect(workspace.fs.stat("docs/a.md")).rejects.toThrow("does not exist")
      expect(await workspace.history.list()).toEqual({ revisions: [] })
      if (mode === "write") expect((await openWorkspaceFiles("content", { definition, mode, partition: "ghost" }).capabilities()).partitions).toBe(true)

      expect(await counts()).toEqual(before)
    })
  }
}

it("keeps at most 64 partition Stores of a Definition in memory", async () => {
  const { definition, open } = await setup()
  const first = open("p0")
  await first.fs.writeFile("a.md", "0")
  await first.snapshot()
  for (let index = 1; index <= 64; index++) await open(`p${index}`).history.head()

  expect(peekCachedPartitionStore(definition, "p0")).toBeUndefined()
  expect(peekCachedPartitionStore(definition, "p64")).toBeDefined()
  expect(await first.fs.readFile("a.md")).toBe("0")
  await first.fs.writeFile("b.md", "1")
  await first.snapshot()
  expect(await open("p1").history.head()).toBeNull()
})

it("deletes the partitions of a deleted Workspace and refuses new ones", async () => {
  const { keys, open, rows, store } = await setup()
  await open("a").history.commit({ ifHead: null, files: { "a.md": "a" } })
  await open().history.commit({ ifHead: null, files: { "a.md": "base" } })

  await store.delete()

  expect(await open().listPartitions()).toEqual([])
  await expect(open("a").fs.readFile("a.md")).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })
  expect((await keys()).some(key => key.includes("/partitions/"))).toBe(false)
  const deleted = await open().history.commit({ ifHead: null, files: { "b.md": "b" } }).catch((error: unknown) => error)
  await expect(open("b").history.commit({ ifHead: null, files: { "b.md": "b" } })).rejects.toEqual(deleted)
  expect((await rows()).partitions.map(row => row.partition)).toEqual(["a"])
})

it("opens a partition of a Workspace that has no row", async () => {
  const { open, rows } = await setup()
  await open("a").history.commit({ ifHead: null, files: { "a.md": "a" } })

  expect((await rows()).workspaces).toHaveLength(1)
  expect(await open("a").fs.readFile("a.md")).toBe("a")
})

it("deletes a partition after the snapshot that its open Store runs", async () => {
  let release!: () => void
  let uploading!: () => void
  const gate = new Promise<void>(resolve => release = resolve)
  const started = new Promise<void>(resolve => uploading = resolve)
  const { keys, open } = await setup("content", {
    blob: blob => ({ ...blob, put: async (...args: Parameters<BlobStorage["put"]>) => {
      uploading()
      await gate
      return await blob.put(...args)
    } }),
  })
  const a = open("a")
  await a.fs.writeFile("a.md", "a")
  const root = open()
  await root.listPartitions()

  const snapshot = a.snapshot()
  await started
  const deleting = root.deletePartition("a")
  await new Promise(resolve => setTimeout(resolve, 50))
  release()
  await expect(snapshot).resolves.toMatchObject({ id: expect.any(String) })
  await deleting

  expect((await keys()).filter(key => key.includes("/partitions/"))).toEqual([])
  await expect(open("a").history.commit({ ifHead: null, files: { "a.md": "again" } })).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })
})

it("runs a Workspace without a partition on a Database that has no partition table", async () => {
  const { open, store } = await setup("content", { tables: historyTables.filter(table => table !== "partitions") })
  const workspace = open()

  await workspace.fs.writeFile("a.md", "a")
  const revision = await workspace.snapshot()
  expect(await workspace.fs.readFile("a.md")).toBe("a")
  expect((await workspace.history.head())?.id).toBe(revision.id)
  expect((await workspace.history.list()).revisions).toHaveLength(1)
  await store.delete()
  await expect(workspace.history.commit({ ifHead: null, files: { "b.md": "b" } })).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })
})
