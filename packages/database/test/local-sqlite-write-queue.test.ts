import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { sql } from "drizzle-orm"
import { afterAll, describe, expect, it } from "vitest"

import { localLibsql } from "../src/runtime/local-client.ts"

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
  const client = localLibsql.createClient({ url: `file:${file}` })
  closers.push(() => client.close())
  const db = localLibsql.drizzle(client, { relations: {} }) as LibSQLDatabase
  await db.run(sql`create table if not exists visits (id integer primary key, source text not null)`)
  return { db, file }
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

  it("shares the queue between two clients of the same file", async () => {
    const { db, file } = await openDatabase()
    const { db: other } = await openDatabase(file)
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
