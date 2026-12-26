import { existsSync } from "node:fs"
import { copyFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { shutdownState } from "@vite-hub/runtime/internal/shutdown"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

import { createLocalSqliteClient } from "../src/runtime/local-client.ts"
import { withSqliteWriteQueue } from "../src/runtime/sqlite-write-queue.ts"

const roots: string[] = []
const closers: Array<() => void> = []
const tmpRoot = existsSync("/dev/shm") ? "/dev/shm" : tmpdir()

afterEach(() => {
  for (const close of closers.splice(0)) close()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await Promise.all(roots.map(dir => rm(dir, { force: true, recursive: true })))
})

async function tempFile() {
  const dir = await mkdtemp(join(tmpRoot, "vitehub-sqlite-wal-"))
  roots.push(dir)
  return join(dir, "app.db")
}

function open(config: Parameters<typeof createLocalSqliteClient>[0]) {
  const client = createLocalSqliteClient(config)
  closers.push(() => client.close())
  return client
}

async function pragma(client: Pick<ReturnType<typeof createClient>, "execute">, name: string) {
  return (await client.execute(`PRAGMA ${name}`)).rows[0]![0]
}

describe("local SQLite journal mode", () => {
  it("moves a file in the default journal mode to WAL, so a plain client sees WAL too", async () => {
    const file = await tempFile()
    const old = createClient({ url: `file:${file}` })
    await old.execute("create table visits (id integer primary key)")
    expect(await pragma(old, "journal_mode")).toBe("delete")
    old.close()

    const client = open({ url: `file:${file}` })
    expect(await pragma(client, "journal_mode")).toBe("wal")

    const plain = createClient({ url: `file:${file}` })
    closers.push(() => plain.close())
    expect(await pragma(plain, "journal_mode")).toBe("wal")
  })

  it("runs every write on a connection with synchronous = NORMAL, also when reads opened more connections", async () => {
    const client = open({ url: `file:${await tempFile()}` })
    await client.execute("create table visits (id integer primary key)")
    await Promise.all(Array.from({ length: 8 }, () => client.execute("select count(*) from visits")))

    const transaction = await client.transaction("write")
    expect(await pragma(transaction, "synchronous")).toBe(1)
    await transaction.rollback()
  })

  it("keeps NORMAL when a read overlaps the writer checkout", async () => {
    const url = `file:${await tempFile()}`
    const sqlite = createClient({ url })
    closers.push(() => sqlite.close())
    await sqlite.execute("PRAGMA journal_mode = WAL")
    const client = withSqliteWriteQueue(sqlite, url, () => sqlite.execute("PRAGMA synchronous = NORMAL"))
    const [transaction] = await Promise.all([
      client.transaction("write"),
      Promise.resolve().then(() => client.execute("select 1")),
    ])
    try {
      expect(await pragma(transaction, "synchronous")).toBe(1)
      expect((await client.execute("select 1")).rows[0]![0]).toBe(1)
    }
    finally {
      await transaction.rollback()
    }
  })

  it("restores full flushes for writes after leaving WAL mode", async () => {
    const client = open({ url: `file:${await tempFile()}` })
    expect(await pragma(client, "journal_mode = DELETE")).toBe("delete")
    const transaction = await client.transaction("write")
    try {
      expect(await pragma(transaction, "synchronous")).toBe(2)
    }
    finally {
      await transaction.rollback()
    }
  })

  it("keeps the journal mode and the full flush of a file that cannot switch to WAL", async () => {
    const file = await tempFile()
    const old = createClient({ url: `file:${file}` })
    await old.execute("create table visits (id integer primary key)")
    closers.push(() => old.close())
    const reader = await old.transaction("read")
    closers.unshift(() => reader.close())
    await reader.execute("select * from visits")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const client = open({ url: `file:${file}`, timeout: 0 })
    expect(await client.execute("select count(*) as count from visits")).toMatchObject({ rows: [{ count: 0 }] })
    expect(await pragma(client, "journal_mode")).toBe("delete")

    const transaction = await client.transaction("read")
    expect(await pragma(transaction, "synchronous")).toBe(2)
    await transaction.rollback()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not switch"))
  })

  it("leaves every commit in the database file when the server stops, so a copy of that file is complete", async () => {
    const files = [await tempFile(), await tempFile()]
    for (const file of files) {
      const client = open({ url: `file:${file}` })
      await client.execute("create table visits (id integer primary key)")
      await client.execute("insert into visits default values")
    }
    const releases = [...shutdownState().releases].filter(entry => entry.name === "database.sqlite")
    expect(releases).toHaveLength(1)
    await releases[0]!.release()

    for (const file of files) {
      await copyFile(file, `${file}.copy`)
      const copy = open({ url: `file:${file}.copy` })
      expect((await copy.execute("select count(*) from visits")).rows[0]![0]).toBe(1)
    }
  })

  it("leaves an in-memory database alone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const client = open({ url: "file::memory:" })
    expect(await pragma(client, "journal_mode")).toBe("memory")
    expect(warn).not.toHaveBeenCalled()
  })
})
