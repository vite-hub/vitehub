import { existsSync } from "node:fs"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createLocalSqliteClient } from "../src/runtime/local-client.ts"

const roots: string[] = []
const closers: Array<() => void> = []
const tmpRoot = existsSync("/dev/shm") ? "/dev/shm" : tmpdir()

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const close of closers.splice(0)) close()
  await Promise.all(roots.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function tempDb(name = "app.db") {
  const dir = await mkdtemp(join(tmpRoot, "vitehub-local-wal-"))
  roots.push(dir)
  return { dir, file: join(dir, name) }
}

describe("local SQLite WAL defaults", () => {
  it("enables WAL and performance pragmas on local file databases", async () => {
    const { dir, file } = await tempDb()
    const client = createLocalSqliteClient({ url: `file:${file}` })
    closers.push(() => client.close())

    await client.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)")
    expect((await client.execute("PRAGMA journal_mode")).rows[0]?.journal_mode).toBe("wal")
    expect(Number((await client.execute("PRAGMA synchronous")).rows[0]?.synchronous)).toBe(2)
    expect(Number((await client.execute("PRAGMA temp_store")).rows[0]?.temp_store)).toBe(2)
    expect(Number((await client.execute("PRAGMA cache_size")).rows[0]?.cache_size)).toBe(-16000)

    const reader = createLocalSqliteClient({ url: `file:${file}` })
    closers.push(() => reader.close())
    await Promise.all([
      (async () => {
        for (let i = 0; i < 40; i++) await client.execute({ args: [`note-${i}`], sql: "INSERT INTO notes (body) VALUES (?)" })
      })(),
      (async () => {
        for (let i = 0; i < 40; i++) await reader.execute("SELECT COUNT(*) as count FROM notes")
      })(),
    ])
    expect(Number((await reader.execute("SELECT COUNT(*) as count FROM notes")).rows[0]?.count)).toBe(40)

    const backup = join(dir, "backup.db")
    await client.execute({ args: [backup], sql: "VACUUM INTO ?" })
    const verified = createLocalSqliteClient({ url: `file:${backup}` })
    closers.push(() => verified.close())
    expect(Number((await verified.execute("SELECT COUNT(*) as count FROM notes")).rows[0]?.count)).toBe(40)
  })

  it("configures reads during a transaction and after reconnect", async () => {
    const { file } = await tempDb()
    const client = createLocalSqliteClient({ url: `file:${file}` })
    closers.push(() => client.close())
    const query = "SELECT cache_size, synchronous FROM pragma_cache_size, pragma_synchronous"
    async function checkPool() {
      const tx = await client.transaction("write")
      try {
        expect((await tx.execute(query)).rows[0]).toMatchObject({ cache_size: -16000, synchronous: 2 })
        expect((await client.execute(query)).rows[0]).toMatchObject({ cache_size: -16000, synchronous: 2 })
      }
      finally {
        tx.close()
      }
    }
    await checkPool()
    await client.reconnect()
    await checkPool()
  })

  it("leaves in-memory databases untouched", async () => {
    const client = createLocalSqliteClient({ url: ":memory:" })
    closers.push(() => client.close())
    expect((await client.execute("PRAGMA journal_mode")).rows[0]?.journal_mode).toBe("memory")
  })

  it("reports a blocked DELETE override and retries after clearing the override", async () => {
    const { file } = await tempDb()
    const url = `file:${file}`
    const writer = createLocalSqliteClient({ url })
    closers.push(() => writer.close())
    await writer.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY)")
    vi.stubEnv("VITEHUB_SQLITE_JOURNAL_MODE", "delete")
    const client = createLocalSqliteClient({ url, timeout: 10 })
    closers.push(() => client.close())
    await expect(client.execute("PRAGMA journal_mode")).rejects.toMatchObject({ code: "SQLITE_BUSY" })
    vi.unstubAllEnvs()
    expect((await client.execute("PRAGMA journal_mode")).rows[0]?.journal_mode).toBe("wal")
  })

  it("respects VITEHUB_SQLITE_JOURNAL_MODE=delete opt-out", async () => {
    vi.stubEnv("VITEHUB_SQLITE_JOURNAL_MODE", "delete")
    const { file } = await tempDb()
    const seed = new DatabaseSync(file)
    seed.exec("PRAGMA journal_mode = WAL")
    seed.close()
    const client = createLocalSqliteClient({ url: `file:${file}` })
    closers.push(() => client.close())
    await client.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY)")
    expect((await client.execute("PRAGMA journal_mode")).rows[0]?.journal_mode).toBe("delete")
  })

  it.skipIf(process.platform === "win32")("opens read-only local SQLite files without failing on WAL setup", async () => {
    vi.stubEnv("VITEHUB_SQLITE_JOURNAL_MODE", "delete")
    const { dir, file } = await tempDb()
    const seed = createLocalSqliteClient({ url: `file:${file}` })
    await seed.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)")
    await seed.execute("INSERT INTO notes (body) VALUES ('hello')")
    seed.close()
    vi.unstubAllEnvs()

    await chmod(file, 0o444)
    await chmod(dir, 0o555)
    try {
      const ro = createLocalSqliteClient({ url: `file:${file}` })
      closers.push(() => ro.close())
      expect((await ro.execute("SELECT body FROM notes")).rows[0]?.body).toBe("hello")
    }
    finally {
      await chmod(dir, 0o755)
      await chmod(file, 0o644)
    }
  })
})
