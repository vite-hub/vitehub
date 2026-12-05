import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

import { runIdempotent } from "../../database/src/runtime/idempotency.ts"
import { createDatabaseLeaseStore } from "../../database/src/runtime/leases.ts"
import { createChannel } from "../src/index.ts"

import type { IdempotencyDatabase } from "../../database/src/runtime/idempotency.ts"
import type { ChannelStore } from "../src/index.ts"

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {})
})

function databaseStore(db: IdempotencyDatabase): ChannelStore {
  return { useLeases: () => createDatabaseLeaseStore(db), withIdempotency: (key, fn, options) => runIdempotent(db, key, fn, options) }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

describe("send({ idempotencyKey })", () => {
  it("calls the adapter once for one key and returns the first receipt", async () => {
    const send = vi.fn(async (_text: string, options: { idempotencyKey?: string }) => ({ id: `message-${send.mock.calls.length}`, key: options.idempotencyKey }))
    const alerts = createChannel("alerts-once", { adapter: { kind: "log", send } })

    const first = await alerts.send("Build finished.", { idempotencyKey: "build:1" })
    const repeat = await alerts.send("Build finished.", { idempotencyKey: "build:1" })
    const other = await alerts.send("Build finished.", { idempotencyKey: "build:2" })

    expect(send).toHaveBeenCalledTimes(2)
    expect(first[1]).toMatchObject({ channel: "alerts-once", id: "message-1", key: "build:1" })
    expect(repeat).toEqual(first)
    expect(other[1]?.id).toBe("message-2")
  })

  it("keeps the keys of each Channel apart", async () => {
    const send = vi.fn(async () => ({ id: "message" }))
    await createChannel("alerts-a", { adapter: { kind: "log", send } }).send("Hi", { idempotencyKey: "same" })
    await createChannel("alerts-b", { adapter: { kind: "log", send } }).send("Hi", { idempotencyKey: "same" })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("frees the key when the send fails", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("provider unavailable")).mockResolvedValue({ id: "message-1" })
    const alerts = createChannel("alerts-retry", { adapter: { kind: "log", send } })

    const [error] = await alerts.send("Build finished.", { idempotencyKey: "build:1" })
    expect(error?.code).toBe("CHANNEL_SEND_FAILED")
    const [, receipt] = await alerts.send("Build finished.", { idempotencyKey: "build:1" })
    expect(receipt?.id).toBe("message-1")
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("answers a repeat that comes while the first send runs with CHANNEL_SEND_IN_PROGRESS", async () => {
    const gate = deferred()
    const send = vi.fn(async () => {
      await gate.promise
      return { id: "message-1" }
    })
    const alerts = createChannel("alerts-busy", { adapter: { kind: "log", send } })

    const first = alerts.send("Build finished.", { idempotencyKey: "build:1" })
    const [error] = await alerts.send("Build finished.", { idempotencyKey: "build:1" })
    gate.resolve()

    expect(error?.code).toBe("CHANNEL_SEND_IN_PROGRESS")
    expect((await first)[1]?.id).toBe("message-1")
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("rejects a key that is not a non-empty string", async () => {
    const send = vi.fn(async () => ({ id: "message-1" }))
    const [error] = await createChannel("alerts-invalid", { adapter: { kind: "log", send } }).send("Hi", { idempotencyKey: "" })
    expect(error?.code).toBe("CHANNEL_INVALID_SEND")
    expect(send).not.toHaveBeenCalled()
  })

  it("passes the key to an adapter that handles it", async () => {
    const send = vi.fn(async (_text: string, _options: { idempotencyKey?: string }) => ({ id: "message-1" }))
    const chat = createChannel("chat-own-keys", { adapter: { kind: "chat", handlesIdempotencyKey: true, send } })

    await chat.send("Hi", { idempotencyKey: "build:1" })
    await chat.send("Hi", { idempotencyKey: "build:1" })

    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith("Hi", { idempotencyKey: "build:1" })
  })

  it("returns CHANNEL_STORE_FAILED when the store fails", async () => {
    const send = vi.fn(async () => ({ id: "message-1" }))
    const cause = new Error("database unavailable")
    const store: ChannelStore = { useLeases: () => { throw cause }, withIdempotency: async () => { throw cause } }
    const [error] = await createChannel("alerts-store", { adapter: { kind: "log", send } }, { store }).send("Hi", { idempotencyKey: "build:1" })
    expect(error?.code).toBe("CHANNEL_STORE_FAILED")
    expect(error?.cause).toBe(cause)
    expect(send).not.toHaveBeenCalled()
  })
})

describe("send({ interval })", () => {
  it("sends once per interval and returns CHANNEL_SEND_PACED with retryAfter in seconds", async () => {
    const send = vi.fn(async () => ({ id: "message-1" }))
    const posts = createChannel("posts-paced", { adapter: { kind: "log", send } })

    const [, receipt] = await posts.send("First link.", { interval: "15m" })
    const [error] = await posts.send("Second link.", { interval: "15m" })

    expect(receipt?.id).toBe("message-1")
    expect(send).toHaveBeenCalledTimes(1)
    expect(error?.code).toBe("CHANNEL_SEND_PACED")
    if (error?.code !== "CHANNEL_SEND_PACED") throw new Error("expected CHANNEL_SEND_PACED")
    expect(error.retryAfter).toBeGreaterThan(14 * 60)
    expect(error.retryAfter).toBeLessThanOrEqual(15 * 60)
  })

  it("sends again after the interval", async () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn(async () => ({ id: "message" }))
      const posts = createChannel("posts-later", { adapter: { kind: "log", send } })
      await posts.send("First link.", { interval: "1s" })
      vi.advanceTimersByTime(1_001)
      const [error] = await posts.send("Second link.", { interval: "1s" })
      expect(error).toBeUndefined()
      expect(send).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not use up the interval when the send fails", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("provider unavailable")).mockResolvedValue({ id: "message-1" })
    const posts = createChannel("posts-failed", { adapter: { kind: "log", send } })

    expect((await posts.send("First link.", { interval: "15m" }))[0]?.code).toBe("CHANNEL_SEND_FAILED")
    expect((await posts.send("First link.", { interval: "15m" }))[1]?.id).toBe("message-1")
  })

  it("answers a repeated idempotencyKey without using the interval", async () => {
    const send = vi.fn(async () => ({ id: "message-1" }))
    const posts = createChannel("posts-both", { adapter: { kind: "log", send } })

    const first = await posts.send("Link.", { idempotencyKey: "hit:example.com", interval: "15m" })
    const repeat = await posts.send("Link.", { idempotencyKey: "hit:example.com", interval: "15m" })
    const [error] = await posts.send("Other link.", { idempotencyKey: "hit:example.org", interval: "15m" })
    const [, later] = await posts.send("Other link.", { idempotencyKey: "hit:example.org" })

    expect(repeat).toEqual(first)
    expect(error?.code).toBe("CHANNEL_SEND_PACED")
    expect(later?.id).toBe("message-1")
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("rejects an interval that is not a duration", async () => {
    const send = vi.fn(async () => ({ id: "message-1" }))
    const posts = createChannel("posts-invalid", { adapter: { kind: "log", send } })
    // @ts-expect-error A number is not a Duration.
    const [error] = await posts.send("Link.", { interval: 900 })
    expect(error?.code).toBe("CHANNEL_INVALID_SEND")
    expect(send).not.toHaveBeenCalled()
  })
})

const directory = await mkdtemp(join(tmpdir(), "vitehub-channels-keys-"))
const server = process.env.VITEHUB_TEST_POSTGRES_URL
const postgresClients = server ? [postgres(server, { onnotice: () => {} }), postgres(server, { onnotice: () => {} })] : []
afterAll(async () => {
  await Promise.all(postgresClients.map(client => client.end()))
  await rm(directory, { force: true, recursive: true })
})

const databases: [string, () => Promise<[IdempotencyDatabase, IdempotencyDatabase]>][] = [
  ["SQLite", async () => {
    const db = drizzleLibsql({ client: createClient({ url: `file:${join(directory, `${crypto.randomUUID()}.sqlite`)}` }) })
    return [db, db]
  }],
  ...postgresClients.length ? [["Postgres", async () => {
    await postgresClients[0]!`DROP TABLE IF EXISTS vitehub_idempotency_keys`
    await postgresClients[0]!`DROP TABLE IF EXISTS vitehub_leases`
    return [drizzlePostgres({ client: postgresClients[0]! }), drizzlePostgres({ client: postgresClients[1]! })]
  }] satisfies [string, () => Promise<[IdempotencyDatabase, IdempotencyDatabase]>]] : [],
]

describe.each(databases)("send({ idempotencyKey }) across two servers on %s", (_name, connect) => {
  it("calls the adapter once", async () => {
    const [left, right] = await connect()
    const send = vi.fn(async () => ({ id: `message-${send.mock.calls.length}` }))
    const definition = { adapter: { kind: "log", send } }
    const servers = [createChannel("alerts", definition, { store: databaseStore(left) }), createChannel("alerts", definition, { store: databaseStore(right) })]

    const concurrent = await Promise.all(servers.map(channel => channel.send("Build finished.", { idempotencyKey: "build:1" })))
    const winner = concurrent.find(([error]) => !error)
    const repeats = await Promise.all(servers.map(channel => channel.send("Build finished.", { idempotencyKey: "build:1" })))

    expect(send).toHaveBeenCalledTimes(1)
    expect(concurrent.map(([error]) => error?.code)).toContainEqual(undefined)
    expect(concurrent.flatMap(([error]) => error ? [error.code] : [])).not.toContain("CHANNEL_SEND_FAILED")
    expect(repeats).toEqual([winner, winner])
  })
})

describe.each(databases)("send({ interval }) across two servers on %s", (_name, connect) => {
  it("sends once and gives the other server retryAfter", async () => {
    const [left, right] = await connect()
    const send = vi.fn(async () => ({ id: "message-1" }))
    const definition = { adapter: { kind: "log", send } }
    const servers = [createChannel("posts", definition, { store: databaseStore(left) }), createChannel("posts", definition, { store: databaseStore(right) })]

    const results = await Promise.all(servers.map(channel => channel.send("Link.", { interval: "15m" })))

    expect(send).toHaveBeenCalledTimes(1)
    const paced = results.flatMap(([error]) => error ? [error] : [])
    expect(paced).toHaveLength(1)
    expect(paced[0]?.code).toBe("CHANNEL_SEND_PACED")
    if (paced[0]?.code !== "CHANNEL_SEND_PACED") throw new Error("expected CHANNEL_SEND_PACED")
    expect(paced[0].retryAfter).toBeGreaterThan(14 * 60)
  })
})
