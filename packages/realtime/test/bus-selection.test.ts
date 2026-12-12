import { afterEach, describe, expect, it } from "vitest"

import { closeRealtimeBuses, createRealtimeNodeBus, resolveRealtimeNodeDriver, useRealtimeBus } from "../src/bus.ts"

describe("the Realtime driver of a Node server", () => {
  it("does not read DATABASE_URL", () => {
    expect(resolveRealtimeNodeDriver("auto", { env: { DATABASE_URL: "postgres://other/unrelated" } })).toEqual({ driver: "memory" })
  })

  it("uses the Default Database when the build found it on Postgres", () => {
    expect(resolveRealtimeNodeDriver("auto", { database: true, env: { DATABASE_URL: "postgres://other/unrelated" } }))
      .toEqual({ driver: "postgres", source: "Default Database" })
  })

  it("prefers REDIS_URL, then REALTIME_POSTGRES_URL over the Default Database", () => {
    const env = { REALTIME_POSTGRES_URL: "postgres://rooms/realtime", REDIS_URL: "redis://cache" }
    expect(resolveRealtimeNodeDriver("auto", { database: true, env })).toMatchObject({ driver: "redis", source: "REDIS_URL" })
    expect(resolveRealtimeNodeDriver("auto", { database: true, env: { REALTIME_POSTGRES_URL: env.REALTIME_POSTGRES_URL } }))
      .toEqual({ driver: "postgres", source: "REALTIME_POSTGRES_URL", url: "postgres://rooms/realtime" })
    expect(resolveRealtimeNodeDriver("postgres", { env })).toMatchObject({ driver: "postgres", source: "REALTIME_POSTGRES_URL" })
  })

  it("requires a connection for an explicit driver", () => {
    expect(() => resolveRealtimeNodeDriver("postgres", { env: { DATABASE_URL: "postgres://other/unrelated" } }))
      .toThrow(expect.objectContaining({ code: "REALTIME_MISSING_BUS_CONNECTION" }))
    expect(() => resolveRealtimeNodeDriver("redis", { env: {} })).toThrow(expect.objectContaining({ code: "REALTIME_MISSING_BUS_CONNECTION" }))
    expect(() => resolveRealtimeNodeDriver("auto", { env: { REALTIME_POSTGRES_URL: "mysql://nope" } }))
      .toThrow(expect.objectContaining({ code: "REALTIME_INVALID_POSTGRES_URL" }))
  })

  it("rejects a Default Database whose client is not postgres.js", async () => {
    await expect(createRealtimeNodeBus("auto", { databases: async () => ({ default: { db: { $client: {} } } }), env: {} }))
      .rejects.toMatchObject({ code: "REALTIME_MISSING_BUS_CONNECTION" })
  })

  it("reads a Redis KV_URL after REDIS_URL", () => {
    expect(resolveRealtimeNodeDriver("auto", { env: { KV_URL: "rediss://default:token@upstash:6379" } }))
      .toEqual({ driver: "redis", source: "KV_URL", url: "rediss://default:token@upstash:6379" })
    expect(resolveRealtimeNodeDriver("auto", { env: { KV_URL: "rediss://upstash", REDIS_URL: "redis://cache" } })).toMatchObject({ source: "REDIS_URL" })
    expect(resolveRealtimeNodeDriver("auto", { env: { KV_URL: "https://upstash.example" } })).toEqual({ driver: "memory" })
    expect(resolveRealtimeNodeDriver("redis", { env: { KV_URL: "redis://kv" } })).toMatchObject({ driver: "redis", source: "KV_URL" })
  })

  it("fails instead of keeping rooms in memory on a shared host", async () => {
    expect(() => resolveRealtimeNodeDriver("auto", { env: {}, shared: true })).toThrow(expect.objectContaining({ code: "REALTIME_MISSING_SHARED_BUS" }))
    expect(resolveRealtimeNodeDriver("auto", { database: true, env: {}, shared: true })).toEqual({ driver: "postgres", source: "Default Database" })
    await expect(createRealtimeNodeBus("auto", { env: {}, shared: true })).rejects.toMatchObject({ code: "REALTIME_MISSING_SHARED_BUS" })
  })

  it("keeps rooms in this process without a connection", async () => {
    await expect(createRealtimeNodeBus("auto", { env: { DATABASE_URL: "postgres://other/unrelated" } })).resolves.toBeUndefined()
  })
})

describe("useRealtimeBus() singleton options", () => {
  afterEach(async () => {
    await closeRealtimeBuses()
  })

  it("reuses the cached bus when normalized options match and rejects conflicting options", async () => {
    const first = useRealtimeBus("auto", { env: {}, namespace: "app-a" })
    const second = useRealtimeBus("auto", { env: {}, namespace: " app-a " })
    const third = useRealtimeBus("auto", { env: { REALTIME_NAMESPACE: "app-a" }, namespace: "ignored" })

    expect(second).toBe(first)
    expect(third).toBe(first)
    await expect(first).resolves.toBeUndefined()

    await expect(useRealtimeBus("auto", { env: {}, namespace: "app-b" }))
      .rejects.toMatchObject({ code: "REALTIME_BUS_OPTIONS_CONFLICT" })
    await expect(useRealtimeBus("auto", { env: { REDIS_URL: "redis://cache" }, namespace: "app-a" }))
      .rejects.toMatchObject({ code: "REALTIME_BUS_OPTIONS_CONFLICT" })

    await closeRealtimeBuses()
    await expect(useRealtimeBus("auto", { env: {}, namespace: "app-b" })).resolves.toBeUndefined()
  })

  it("reuses the cached bus for the same borrowed Postgres client and rejects a different one", async () => {
    const createClient = () => {
      const query = async () => Object.assign([], { count: 0 })
      return Object.assign(query, {
        begin: async <T>(task: (transaction: unknown) => Promise<T>) => await task(query),
        end: async () => {},
        listen: async () => ({ unlisten: async () => {} }),
        options: {},
      })
    }
    const firstClient = createClient()
    const secondClient = createClient()

    const first = await useRealtimeBus("postgres", {
      databases: async () => ({ default: { db: { $client: firstClient } } }),
      env: {},
      namespace: "app-a",
    })
    const sameClient = await useRealtimeBus("postgres", {
      databases: async () => ({ default: { db: { $client: firstClient } } }),
      env: {},
      namespace: "app-a",
    })
    expect(sameClient).toBe(first)

    await expect(useRealtimeBus("postgres", {
      databases: async () => ({ default: { db: { $client: secondClient } } }),
      env: {},
      namespace: "app-a",
    })).rejects.toMatchObject({ code: "REALTIME_BUS_OPTIONS_CONFLICT" })
  })
})
