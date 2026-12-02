import { existsSync } from "node:fs"
import { mkdtemp, rm, symlink } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { sql } from "drizzle-orm"
import { afterAll, describe, expect, it, vi } from "vitest"

import { createLocalSqliteClient, localLibsql } from "../src/runtime/local-client.ts"

import type { AddressInfo } from "node:net"
import type { LibSQLDatabase } from "drizzle-orm/libsql"

const roots: string[] = []
const closers: Array<() => void> = []
const tmpRoot = existsSync("/dev/shm") ? "/dev/shm" : tmpdir()

afterAll(async () => {
  for (const close of closers) close()
  await Promise.all(roots.map(dir => rm(dir, { force: true, recursive: true })))
})

async function openDatabase(file?: string) {
  if (!file) {
    const dir = await mkdtemp(join(tmpRoot, "vitehub-sqlite-queue-"))
    roots.push(dir)
    file = join(dir, "app.db")
  }
  const client = createLocalSqliteClient({ timeout: 100, url: `file:${file}` })
  closers.push(() => client.close())
  const db = localLibsql.drizzle(client, { relations: {} }) as LibSQLDatabase
  await db.run(sql`create table if not exists visits (id integer primary key, source text not null)`)
  return { client, db, file }
}

async function count(db: LibSQLDatabase) {
  const rows = await db.all<{ count: number }>(sql`select count(*) as count from visits`)
  return Number(rows[0]!.count)
}

describe("local SQLite write queue", () => {
  it("does not freeze the server when a request writes during another request's transaction", async () => {
    const { db } = await openDatabase()
    const server = createServer(async (request, response) => {
      try {
        if (request.url === "/checkout") {
          await db.transaction(async (tx) => {
            await tx.run(sql`insert into visits (source) values ('checkout')`)
            await sleep(30)
          })
        }
        else if (request.url?.startsWith("/visit")) {
          await db.run(sql`insert into visits (source) values ('visit')`)
        }
        response.end("ok")
      }
      catch (error) {
        response.statusCode = 500
        response.end(error instanceof Error ? error.message : String(error))
      }
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    closers.push(() => server.close())
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const get = async (path: string) => {
      const response = await fetch(`${base}${path}`)
      return `${path} -> ${response.status} ${await response.text()}`
    }

    const started = performance.now()
    const checkout = get("/checkout")
    await sleep(10)
    const results = await Promise.all([checkout, get("/visit?1"), get("/visit?2"), get("/visit?3"), get("/health")])
    const elapsed = performance.now() - started

    expect(results).toEqual([
      "/checkout -> 200 ok",
      "/visit?1 -> 200 ok",
      "/visit?2 -> 200 ok",
      "/visit?3 -> 200 ok",
      "/health -> 200 ok",
    ])
    expect(elapsed).toBeLessThan(1_000)
    expect(await count(db)).toBe(4)
  }, 30_000)

  it("runs transactions that start together one after another", async () => {
    const { db } = await openDatabase()
    const started = performance.now()
    await Promise.all(Array.from({ length: 3 }, (_, index) => db.transaction(async (tx) => {
      await tx.run(sql`insert into visits (source) values (${`tx-${index}`})`)
      await sleep(20)
    })))
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(await count(db)).toBe(3)
  }, 30_000)

  it.each(["relative path", "symlink"])("shares the queue through a %s", async (alias) => {
    const { db, file } = await openDatabase()
    const aliasPath = alias === "relative path" ? relative(process.cwd(), file) : `${file}.link`
    if (alias === "symlink") await symlink(file, aliasPath)
    const { db: other } = await openDatabase(aliasPath)
    const started = performance.now()
    await Promise.all([
      db.transaction(async (tx) => {
        await tx.run(sql`insert into visits (source) values ('first')`)
        await sleep(30)
      }),
      sleep(5).then(() => other.run(sql`insert into visits (source) values ('second')`)),
    ])
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(await count(db)).toBe(2)
    await expect(db.transaction(() => other.run(sql`insert into visits (source) values ('nested')`)))
      .rejects.toMatchObject({ cause: { code: "DATABASE_WRITE_INSIDE_TRANSACTION" } })
  }, 30_000)

  it("reads through db during a transaction without waiting for it", async () => {
    const { db } = await openDatabase()
    await db.run(sql`insert into visits (source) values ('before')`)
    const result = await db.transaction(async (tx) => {
      await tx.run(sql`insert into visits (source) values ('inside')`)
      return { outside: await count(db), inside: await count(tx as unknown as LibSQLDatabase) }
    })
    expect(result).toEqual({ outside: 1, inside: 2 })
  }, 30_000)

  it("lets CTE and read PRAGMA queries bypass a held write lock", async () => {
    const { client, db } = await openDatabase()
    await db.transaction(async () => {
      const read = `WITH RECURSIVE "update"(label) AS NOT MATERIALIZED (SELECT replace('visit-1', '-', ' ')) SELECT label FROM "update"`
      expect((await client.execute(read)).rows[0]?.label).toBe("visit 1")
      expect((await client.batch([[read]], "read"))[0]?.rows[0]?.label).toBe("visit 1")
      expect((await client.execute("PRAGMA main.table_info(visits)")).rows).toHaveLength(2)
    })
  })

  it("queues PRAGMA setters, checkpoints, CTE writes, and lock-taking batches", async () => {
    const { client, db } = await openDatabase()
    const codedError = { code: "DATABASE_WRITE_INSIDE_TRANSACTION" }
    await db.transaction(async () => {
      await expect(client.execute("PRAGMA user_version(42)")).rejects.toMatchObject(codedError)
      await expect(client.execute("PRAGMA wal_checkpoint(TRUNCATE)")).rejects.toMatchObject(codedError)
      await expect(client.execute("EXPLAIN PRAGMA wal_checkpoint(TRUNCATE)")).rejects.toMatchObject(codedError)
      await expect(client.execute("WITH value AS (SELECT 'inside') INSERT INTO visits (source) SELECT * FROM value")).rejects.toMatchObject(codedError)
      await expect(client.batch(["SELECT 1"], "write")).rejects.toMatchObject(codedError)
      await expect(client.batch(["INSERT INTO visits (source) VALUES ('inside')"], "read")).rejects.toMatchObject(codedError)
    })
  })

  it("times out a raw client write without admitting later writers early", async () => {
    const { client, file } = await openDatabase()
    const { client: peer } = await openDatabase(file)
    const held = await client.transaction()
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const insert = "INSERT INTO visits (source) VALUES ('queued')"
      const failures: unknown[] = []
      void client.execute(insert).catch((error: unknown) => failures.push(error))
      await vi.advanceTimersByTimeAsync(1)
      const next = peer.execute(insert)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(failures).toEqual([expect.objectContaining({ code: "SQLITE_BUSY" })])
      expect((await peer.execute("SELECT source FROM visits")).rows).toHaveLength(0)
      await held.commit()
      await next
      expect((await peer.execute("SELECT source FROM visits")).rows).toHaveLength(1)
    }
    finally {
      vi.useRealTimers()
      held.close()
    }
  })

  it("breaks a wait cycle between transactions on two files", async () => {
    const { client: first, db: firstDb } = await openDatabase()
    const { client: second, db: secondDb } = await openDatabase()
    let signalBothOpen!: () => void
    const bothOpen = new Promise<void>(resolve => (signalBothOpen = resolve))
    let open = 0
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const failures: unknown[] = []
      const attempts = [[firstDb, second], [secondDb, first]] as const
      const finished = attempts.map(([db, peer]) => db.transaction(async () => {
        if (++open === 2) signalBothOpen()
        await bothOpen
        await peer.execute("INSERT INTO visits (source) VALUES ('cross-file')")
      }).catch((error: unknown) => failures.push(error)))
      await bothOpen
      await vi.advanceTimersByTimeAsync(5_000)
      expect(failures).toContainEqual(expect.objectContaining({ code: "SQLITE_BUSY" }))
      await Promise.all(finished)
      expect(await count(firstDb) + await count(secondDb)).toBeLessThan(2)
    }
    finally {
      vi.useRealTimers()
      first.close()
      second.close()
    }
  })

  it.each(["close", "reconnect"] as const)("releases native transaction leases on client %s", async (operation) => {
    const { client, file } = await openDatabase()
    const { client: peer } = await openDatabase(file)
    const tx = await client.transaction()
    await tx.execute("INSERT INTO visits (source) VALUES ('rolled back')")
    try {
      await client[operation]()
      expect(tx.closed).toBe(true)
      await expect(Promise.race([
        peer.execute("INSERT INTO visits (source) VALUES ('peer')").then(result => result.rowsAffected),
        sleep(500, "still waiting", { ref: false }),
      ])).resolves.toBe(1)
      expect((await peer.execute("SELECT source FROM visits")).rows.map(row => row.source)).toEqual(["peer"])
    }
    finally {
      tx.close()
    }
  })

  it("throws a coded error for a db write inside a transaction, and rolls the transaction back", async () => {
    const { db } = await openDatabase()
    const started = performance.now()
    const error = await db.transaction(async (tx) => {
      await tx.run(sql`insert into visits (source) values ('inside')`)
      await db.run(sql`insert into visits (source) values ('outside')`)
    }).catch((error: unknown) => error)
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(error).toMatchObject({ cause: { code: "DATABASE_WRITE_INSIDE_TRANSACTION" } })
    expect(await count(db)).toBe(0)

    const nested = await db.transaction(() => db.transaction(async () => {})).catch((error: unknown) => error)
    expect(nested).toMatchObject({ code: "DATABASE_WRITE_INSIDE_TRANSACTION" })

    await db.run(sql`insert into visits (source) values ('after')`)
    expect(await count(db)).toBe(1)
  }, 30_000)
})
