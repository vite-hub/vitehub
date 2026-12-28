import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { createClient } from "@libsql/client"
import postgres from "postgres"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { getInstanceId, instanceIdEnv } from "../src/instance.ts"
import { createMemoryLeaseStore, createSqlLeaseStore, leaseTable } from "../src/lease.ts"
import { stubEnv } from "./support/lifecycle.ts"

import type { LeaseSqlClient, LeaseStore } from "../src/lease.ts"

const execFileAsync = promisify(execFile)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function ok<T>([error, data]: [unknown, T]): T {
  if (error) throw error
  return data
}

interface Target {
  name: string
  store(): Promise<LeaseStore>
  stores?(count: number): Promise<LeaseStore[]>
}

const postgresUrl = process.env.VITEHUB_TEST_POSTGRES_URL
const cleanups: (() => Promise<void>)[] = []
afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
})

let sqliteRoot: string
beforeAll(async () => {
  sqliteRoot = await mkdtemp(join(tmpdir(), "vitehub-lease-"))
  cleanups.push(() => rm(sqliteRoot, { force: true, recursive: true }))
})

let sqliteFiles = 0
const postgresClient = (url: string): LeaseSqlClient => {
  const sql = postgres(url, { max: 1, onnotice: () => {} })
  cleanups.push(() => sql.end())
  return { dialect: "postgresql", query: async (text, params) => await sql.unsafe(text, params) }
}

const targets: Target[] = [
  { name: "memory", store: async () => createMemoryLeaseStore() },
  libsqlTarget(),
  ...(postgresUrl ? [postgresTarget(postgresUrl)] : []),
]

function libsqlClient(file: string): LeaseSqlClient {
  const client = createClient({ url: `file:${file}` })
  cleanups.push(async () => client.close())
  return { dialect: "sqlite", query: async (sql, args) => (await client.execute({ sql, args })).rows }
}

function libsqlTarget(): Target {
  async function stores(count: number) {
    const file = join(sqliteRoot, `leases-${++sqliteFiles}.db`)
    return Array.from({ length: count }, () => createSqlLeaseStore(libsqlClient(file)))
  }
  return { name: "libSQL", store: async () => (await stores(1))[0]!, stores }
}

function postgresTarget(url: string): Target {
  async function stores(count: number) {
    const admin = postgres(url, { max: 1, onnotice: () => {} })
    await admin.unsafe(`drop table if exists ${leaseTable}`)
    await admin.end()
    return Array.from({ length: count }, () => createSqlLeaseStore(postgresClient(url)))
  }
  return { name: "Postgres", store: async () => (await stores(1))[0]!, stores }
}

describe.each(targets)("$name lease store", (target) => {
  it("gives a free key to one caller and refuses the others", async () => {
    const store = await target.store()
    const lease = ok(await store.acquire("report:daily", { ttl: "30s", owner: "instance-a" }))

    expect(lease).toMatchObject({ key: "report:daily", owner: "instance-a" })
    expect(lease!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 25_000)
    expect(ok(await store.acquire("report:daily", { ttl: "30s", owner: "instance-a" }))).toBeNull()
    expect(ok(await store.acquire("report:daily", { ttl: "30s", owner: "instance-b" }))).toBeNull()
    expect(ok(await store.get("report:daily"))).toEqual({ key: "report:daily", id: lease!.id, owner: "instance-a", expiresAt: lease!.expiresAt })
    expect(ok(await store.acquire("report:weekly", { ttl: "30s" }))).toMatchObject({ key: "report:weekly", owner: getInstanceId() })
  })

  it("frees the key on release", async () => {
    const store = await target.store()
    const lease = ok(await store.acquire("job", { ttl: "30s" }))!

    expect(ok(await lease.release())).toBe(true)
    expect(ok(await store.get("job"))).toBeNull()
    expect(ok(await lease.release())).toBe(false)
    expect(ok(await store.acquire("job", { ttl: "30s" }))).not.toBeNull()
  })

  it("lets a new owner in after the TTL, and the old holder cannot release or renew it", async () => {
    const store = await target.store()
    const old = ok(await store.acquire("job", { ttl: "0.2s", owner: "old" }))!
    await sleep(400)

    const next = ok(await store.acquire("job", { ttl: "30s", owner: "new" }))!
    expect(next).toMatchObject({ owner: "new" })
    expect(next.id).not.toBe(old.id)
    expect(ok(await old.release())).toBe(false)
    expect(ok(await old.renew())).toBe(false)
    expect(ok(await store.get("job"))).toMatchObject({ id: next.id, owner: "new" })
  })

  it("does not renew an expired lease that no other caller took", async () => {
    const store = await target.store()
    const old = ok(await store.acquire("job", { ttl: "0.2s", owner: "old" }))!
    const first = old.expiresAt
    await sleep(400)

    expect(ok(await store.get("job"))).toBeNull()
    expect(ok(await old.renew({ ttl: "30s" }))).toBe(false)
    expect(old.expiresAt).toBe(first)
    expect(ok(await store.get("job"))).toBeNull()
    expect(ok(await store.acquire("job", { ttl: "30s", owner: "new" }))).toMatchObject({ owner: "new" })
  })

  it("keeps a renewed lease past its first TTL", async () => {
    const store = await target.store()
    const lease = ok(await store.acquire("leader", { ttl: "2s" }))!
    const first = lease.expiresAt.getTime()

    expect(ok(await lease.renew({ ttl: "30s" }))).toBe(true)
    expect(lease.expiresAt.getTime()).toBeGreaterThan(first)
    await sleep(Math.max(0, first - Date.now()) + 200)
    expect(ok(await store.acquire("leader", { ttl: "30s" }))).toBeNull()
    expect(ok(await store.get("leader"))?.id).toBe(lease.id)
  })

  it("keeps the later end when a renew asks for a shorter TTL", async () => {
    const store = await target.store()
    const lease = ok(await store.acquire("leader", { ttl: "30s" }))!
    const first = lease.expiresAt.getTime()

    expect(ok(await lease.renew({ ttl: "0.2s" }))).toBe(true)
    expect(lease.expiresAt.getTime()).toBe(first)
    await sleep(400)
    expect(ok(await store.get("leader"))).toMatchObject({ id: lease.id, expiresAt: new Date(first) })
    expect(ok(await store.acquire("leader", { ttl: "30s" }))).toBeNull()
  })

  it("gives one key to exactly one of many concurrent callers", async () => {
    const stores = target.stores ? await target.stores(8) : [await target.store()]
    const attempts = await Promise.all(Array.from({ length: 64 }, (_, index) =>
      stores[index % stores.length]!.acquire("schedule:nightly:2026-11-09", { ttl: "30s", owner: `caller-${index}` })))

    const winners = attempts.map(ok).filter(lease => lease !== null)
    expect(winners).toHaveLength(1)
    expect(ok(await stores[0]!.get("schedule:nightly:2026-11-09"))).toMatchObject({ id: winners[0]!.id })
  }, 30_000)

  it("gives an expired lease to exactly one of many concurrent callers", async () => {
    const stores = target.stores ? await target.stores(8) : [await target.store()]
    const expired = ok(await stores[0]!.acquire("leader", { ttl: "0.2s", owner: "crashed" }))!
    await sleep(400)

    const attempts = await Promise.all(Array.from({ length: 64 }, (_, index) =>
      stores[index % stores.length]!.acquire("leader", { ttl: "30s", owner: `caller-${index}` })))

    const winners = attempts.map(ok).filter(lease => lease !== null)
    expect(winners).toHaveLength(1)
    expect(ok(await expired.release())).toBe(false)
    expect(ok(await stores[0]!.get("leader"))).toMatchObject({ id: winners[0]!.id })
  }, 30_000)

  it("rejects a TTL that is not a duration longer than 0", async () => {
    const store = await target.store()
    const [zero] = await store.acquire("job", { ttl: "0s" })
    expect(zero).toMatchObject({ code: "RUNTIME_LEASE_INVALID_TTL" })
    for (const ttl of [30, -1, Number.NaN, "soon", "-5s"]) {
      const [error] = await store.acquire("job", { ttl: ttl as never })
      expect(error).toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    }
    const [bare] = await store.acquire("job", { ttl: 30 as never })
    expect(bare).toMatchObject({ code: "RUNTIME_DURATION_INVALID", fix: expect.stringContaining('"30ms"') })
    const lease = ok(await store.acquire("job", { ttl: "30s" }))!
    expect((await lease.renew({ ttl: "0s" }))[0]).toMatchObject({ code: "RUNTIME_LEASE_INVALID_TTL" })
  })
})

describe.skipIf(!postgresUrl)("Postgres lease lock waits", () => {
  async function openLockWaitFixture() {
    const options = { max: 1, onnotice: () => {} }
    const sql = postgres(postgresUrl!, options)
    const blocker = postgres(postgresUrl!, options)
    const observer = postgres(postgresUrl!, options)
    cleanups.push(() => sql.end(), () => blocker.end(), () => observer.end())
    await sql.unsafe(`drop table if exists ${leaseTable}`)
    const store = createSqlLeaseStore({ dialect: "postgresql", query: async (text, params) => await sql.unsafe(text, params) })
    const [connection] = await sql.unsafe("select pg_backend_pid() as pid")
    const waitUntilBlocked = async (client: postgres.Sql) => {
      await expect.poll(async () => {
        const [row] = await client.unsafe("select cardinality(pg_blocking_pids($1)) > 0 as blocked", [connection!.pid])
        return row!.blocked
      }).toBe(true)
    }
    return { blocker, observer, sql, store, waitUntilBlocked }
  }

  it("does not renew a lease that expires while waiting for an unchanged row", async () => {
    const { blocker, sql, store, waitUntilBlocked } = await openLockWaitFixture()
    const original = ok(await store.acquire("blocked-job", { ttl: "5s" }))!
    const expiresAt = original.expiresAt.getTime()
    await blocker.unsafe("begin")
    let pending: ReturnType<typeof original.renew> | undefined
    try {
      await blocker.unsafe(`select "key" from ${leaseTable} where "key" = 'blocked-job' for update`)
      pending = original.renew({ ttl: "60s" })
      await waitUntilBlocked(blocker)
      await blocker.unsafe("select pg_sleep_until(to_timestamp(cast($1 as double precision) / 1000))", [expiresAt])
      await blocker.unsafe("commit")

      expect(ok(await pending)).toBe(false)
      const [row] = await sql.unsafe(`select expires_at from ${leaseTable} where "key" = 'blocked-job'`)
      expect(Number(row!.expires_at)).toBe(expiresAt)
    }
    finally {
      await blocker.unsafe("rollback")
      await pending
    }
  }, 15_000)

  it.each(["acquire", "renew"] as const)("starts the %s TTL after obtaining the row lock", async (operation) => {
    const { blocker, observer, sql, store, waitUntilBlocked } = await openLockWaitFixture()
    const original = ok(await store.acquire("blocked-job", { ttl: "30s" }))!
    if (operation === "acquire") await sql.unsafe(`update ${leaseTable} set expires_at = 0 where "key" = 'blocked-job'`)
    await blocker.unsafe("begin")
    let pending: Promise<unknown> | undefined
    try {
      await blocker.unsafe(`select "key" from ${leaseTable} where "key" = 'blocked-job' for update`)
      const ttl = "60s"
      const result = (async () => {
        if (operation === "acquire") return ok(await store.acquire("blocked-job", { ttl }))
        expect(ok(await original.renew({ ttl }))).toBe(true)
        return original
      })()
      pending = result
      await waitUntilBlocked(observer)
      await observer.unsafe("select pg_sleep(0.7)")
      const [released] = await blocker.unsafe("select (extract(epoch from clock_timestamp()) * 1000)::bigint as now")
      await blocker.unsafe("commit")

      const held = await result
      expect(held).not.toBeNull()
      const [row] = await observer.unsafe(`select id, expires_at from ${leaseTable} where "key" = 'blocked-job'`)
      expect(Number(row!.expires_at) - Number(released!.now)).toBeGreaterThanOrEqual(60_000)
      expect(row!.id).toBe(held!.id)
      expect(ok(await store.get("blocked-job"))).toMatchObject({ id: held!.id, expiresAt: held!.expiresAt })
      expect(ok(await store.acquire("blocked-job", { ttl: "30s" }))).toBeNull()
    }
    finally {
      await blocker.unsafe("rollback")
      await pending
    }
  })
})

describe("node:sqlite lease store across processes", () => {
  type Outcome = { error: string, cause: string } | { id: string } | null
  const fixture = fileURLToPath(new URL("./fixtures/lease-sqlite-process.ts", import.meta.url))

  async function race(file: string, key: string): Promise<Outcome[]> {
    const startAt = Date.now() + 1_500
    const outputs = await Promise.all(Array.from({ length: 8 }, async () => {
      const { stdout } = await execFileAsync(process.execPath, [fixture, file, key, "4", String(startAt), "30"])
      return JSON.parse(stdout) as Outcome[]
    }))
    return outputs.flat()
  }

  it("gives a free key and an expired lease to exactly one of 8 processes, with no busy errors", async () => {
    const file = join(sqliteRoot, "processes.db")
    const db = new DatabaseSync(file)
    cleanups.push(async () => db.close())
    const store = createSqlLeaseStore({ dialect: "sqlite", query: async (sql, params) => db.prepare(sql).all(...params) })

    const free = await race(file, "nightly")
    expect(free.filter(outcome => outcome && "error" in outcome)).toEqual([])
    const first = free.filter(outcome => outcome && "id" in outcome)
    expect(first).toHaveLength(1)
    expect(ok(await store.get("nightly"))).toMatchObject(first[0]!)

    const crashed = ok(await store.acquire("leader", { ttl: "0.2s", owner: "crashed" }))!
    await sleep(400)
    const expired = await race(file, "leader")
    expect(expired.filter(outcome => outcome && "error" in outcome)).toEqual([])
    const winners = expired.filter(outcome => outcome && "id" in outcome)
    expect(winners).toHaveLength(1)
    expect(ok(await crashed.release())).toBe(false)
    expect(ok(await store.get("leader"))).toMatchObject(winners[0]!)
  }, 60_000)
})

describe("SQL lease store", () => {
  it("returns RUNTIME_LEASE_FAILED with the Database error as cause", async () => {
    const cause = new Error("connection refused")
    const store = createSqlLeaseStore({ dialect: "postgresql", query: async () => { throw cause } })

    const [error, lease] = await store.acquire("job", { ttl: "30s" })

    expect(lease).toBeUndefined()
    expect(error).toMatchObject({ code: "RUNTIME_LEASE_FAILED", cause })
    expect(error?.message).toContain("could not acquire the lease \"job\"")
  })

  it("creates the table again when it is gone, as after a test reset", async () => {
    const db = new DatabaseSync(":memory:")
    const store = createSqlLeaseStore({ dialect: "sqlite", query: async (sql, params) => db.prepare(sql).all(...params) })
    ok(await store.acquire("job", { ttl: "30s" }))

    db.exec(`drop table ${leaseTable}`)

    expect(ok(await store.get("job"))).toBeNull()
    expect(ok(await store.acquire("job", { ttl: "30s" }))).not.toBeNull()
  })

  it("runs a statement again on SQLITE_BUSY that a driver wraps in `cause`, as Drizzle does", async () => {
    const db = new DatabaseSync(":memory:")
    let busy = 1
    const store = createSqlLeaseStore({
      dialect: "sqlite",
      async query(sql, params) {
        if (sql.startsWith("insert") && busy-- > 0) {
          throw new Error(`Failed query: ${sql}`, { cause: Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }) })
        }
        return db.prepare(sql).all(...params)
      },
    })

    expect(ok(await store.acquire("job", { ttl: "30s" }))).not.toBeNull()
    expect(busy).toBe(-1)
  })

  it("writes Postgres placeholders in order and creates the table once under a lock", async () => {
    const statements: { sql: string, params: unknown[] }[] = []
    const store = createSqlLeaseStore({
      dialect: "postgresql",
      async query(sql, params) {
        statements.push({ sql, params })
        if (sql.startsWith("select 1")) throw new Error("relation does not exist")
        return sql.startsWith("insert") ? [{ id: params[1], expires_at: "1800000000000" }] : []
      },
    })

    const lease = ok(await store.acquire("job", { ttl: "1.5s", owner: "a" }))!
    ok(await store.acquire("other", { ttl: "1s" }))

    expect(lease.expiresAt).toEqual(new Date(1_800_000_000_000))
    const ddl = statements.filter(statement => statement.sql.includes("create table"))
    expect(ddl).toHaveLength(1)
    expect(ddl[0]!.sql).toContain("pg_advisory_xact_lock")
    const insert = statements.find(statement => statement.sql.startsWith("insert"))!
    expect(insert.sql).toContain("values ($1, $2, $3, (extract(epoch from clock_timestamp()) * 1000)::bigint + cast($4 as bigint))")
    expect(insert.sql).not.toContain("?")
    expect(insert.params).toEqual(["job", lease.id, "a", 1500, 1500])

    const sweeps = statements.filter(statement => statement.sql.startsWith("delete"))
    expect(sweeps).toHaveLength(1)
    expect(sweeps[0]!.sql).toContain("ctid = any(array(select ctid from vitehub_leases where expires_at <= (select (extract(epoch from clock_timestamp()) * 1000)::bigint) order by expires_at limit 500 for update skip locked))")
  })

  it("bounds each periodic expiry sweep to 500 rows on SQLite and preserves live leases", async () => {
    const db = new DatabaseSync(":memory:")
    const statements: string[] = []
    const store = createSqlLeaseStore({
      dialect: "sqlite",
      async query(sql, params) {
        statements.push(sql)
        return db.prepare(sql).all(...params)
      },
    })

    ok(await store.acquire("live-init", { ttl: "5m" }))
    const now = Date.now()
    db.exec("begin")
    const insert = db.prepare(`insert into ${leaseTable} ("key", id, owner, expires_at) values (?, ?, ?, ?)`)
    for (let i = 0; i < 600; i++) insert.run(`expired-${i}`, `eid-${i}`, "old", now - 60_000 - i)
    for (let i = 0; i < 5; i++) insert.run(`live-${i}`, `lid-${i}`, "active", now + 300_000)
    db.exec("commit")

    statements.length = 0
    const sweeper = createSqlLeaseStore({
      dialect: "sqlite",
      async query(sql, params) {
        statements.push(sql)
        return db.prepare(sql).all(...params)
      },
    })
    ok(await sweeper.acquire("fresh", { ttl: "5m" }))

    const sweepSql = statements.find(sql => sql.startsWith("delete"))
    expect(sweepSql).toContain("rowid in (select rowid from vitehub_leases where expires_at <=")
    expect(sweepSql).toContain("order by expires_at limit 500")
    const remainingExpired = (db.prepare(`select count(*) as count from ${leaseTable} where "key" like 'expired-%'`).get() as { count: number }).count
    const remainingLive = (db.prepare(`select count(*) as count from ${leaseTable} where "key" like 'live-%'`).get() as { count: number }).count
    expect(remainingExpired).toBe(100)
    expect(remainingLive).toBe(6)
    ok(await sweeper.acquire("next", { ttl: "5m" }))
    expect(db.prepare(`select count(*) as count from ${leaseTable} where "key" like 'expired-%'`).get()).toMatchObject({ count: 0 })
    ok(await sweeper.acquire("throttled", { ttl: "5m" }))
    expect(statements.filter(sql => sql.startsWith("delete"))).toHaveLength(2)
    expect(ok(await sweeper.get("live-0"))).toMatchObject({ key: "live-0", id: "lid-0", owner: "active" })
  })

  it("retries a failed expiry sweep on the next acquire", async () => {
    const db = new DatabaseSync(":memory:")
    const seed = createSqlLeaseStore({ dialect: "sqlite", query: async (sql, params) => db.prepare(sql).all(...params) })
    ok(await seed.acquire("init", { ttl: "5m" }))
    db.prepare(`insert into ${leaseTable} ("key", id, owner, expires_at) values (?, ?, ?, ?)`).run("stale", "sid", "old", Date.now() - 60_000)

    let failDelete = true
    const store = createSqlLeaseStore({
      dialect: "sqlite",
      async query(sql, params) {
        if (failDelete && sql.startsWith("delete")) {
          failDelete = false
          throw new Error("transient sweep failure")
        }
        return db.prepare(sql).all(...params)
      },
    })

    const [firstError] = await store.acquire("job", { ttl: "30s" })
    expect(firstError).toMatchObject({ code: "RUNTIME_LEASE_FAILED" })
    expect(ok(await store.acquire("job", { ttl: "30s" }))).not.toBeNull()
    const staleCount = (db.prepare(`select count(*) as count from ${leaseTable} where "key" = 'stale'`).get() as { count: number }).count
    expect(staleCount).toBe(0)
  })
})

describe("getInstanceId", () => {
  it("reads VITEHUB_INSTANCE_ID, else keeps one generated id for the process", () => {
    stubEnv(instanceIdEnv, undefined)
    const generated = getInstanceId()
    expect(generated).toMatch(new RegExp(`:${process.pid}:[0-9a-f]{8}$`))
    expect(getInstanceId()).toBe(generated)
    stubEnv(instanceIdEnv, " web-1 ")
    expect(getInstanceId()).toBe("web-1")
  })
})
