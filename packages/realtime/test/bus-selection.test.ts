import { Redis } from "ioredis"
import postgres from "postgres"
import { afterEach, describe, expect, it, vi } from "vitest"

import { closeRealtimeBuses, createRealtimeNodeBus, inspectRealtimeBus, logRealtimeNodeDriver, resolveRealtimeNodeDriver, useRealtimeBus } from "../src/bus.ts"
import { resetTrackedRealtimeBusStatus } from "../src/bus-status.ts"
import { inspectRealtimeBus as inspectFromInspect } from "../src/inspect.ts"
import { inspectRealtimeBus as inspectFromServer } from "../src/server.ts"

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

describe("sanitized runtime bus inspection", () => {
  afterEach(async () => {
    await closeRealtimeBuses()
    resetTrackedRealtimeBusStatus()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it("exposes the same inspectRealtimeBus helper from bus, server, and inspect modules", () => {
    expect(inspectFromServer).toBe(inspectRealtimeBus)
    expect(inspectFromInspect).toBe(inspectRealtimeBus)
  })

  it("does not infer an active bus from unrelated Redis configuration", () => {
    vi.stubEnv("REDIS_URL", "redis://cache")
    expect(inspectRealtimeBus()).toMatchObject({ driver: null, scope: "in-process", source: null, status: "idle" })
    expect(inspectRealtimeBus("auto")).toMatchObject({ driver: "redis", scope: "shared", status: "idle" })
    expect(inspectRealtimeBus().driver).toBeNull()
  })

  it.each(["postgres", "redis"] as const)("reports the result of the first %s subscription", async (driver) => {
    const subscription = Promise.withResolvers<void>()
    const subscribe = vi.fn(() => subscription.promise)
    if (driver === "redis") {
      vi.spyOn(Redis.prototype, "connect").mockResolvedValue(undefined)
      vi.spyOn(Redis.prototype, "subscribe").mockImplementation(async () => {
        await subscribe()
        return 1
      })
      vi.spyOn(Redis.prototype, "quit").mockResolvedValue("OK")
    }
    const transaction = async () => []
    const sql = Object.assign(transaction, {
      options: postgres().options,
      begin: async (run: (transaction: () => Promise<never[]>) => Promise<void>) => await run(transaction),
      listen: async () => {
        await subscribe()
        return { unlisten: async () => {} }
      },
      end: async () => {},
    })
    const options = { databases: async () => ({ default: { db: { $client: sql } } }), env: { REDIS_URL: "redis://cache" } }
    const bus = await useRealtimeBus(driver, options)
    expect(bus).toBeDefined()
    expect(inspectRealtimeBus()).toMatchObject({ driver, status: "idle" })
    const subscribing = bus!.subscribe(() => {})
    expect(subscribe).toHaveBeenCalledOnce()
    expect(inspectRealtimeBus()).toMatchObject({ driver, status: "connecting" })

    const failure = new Error("subscription rejected by service: private details")
    subscription.reject(failure)
    await expect(subscribing).rejects.toBe(failure)
    expect(inspectRealtimeBus()).toMatchObject({ driver, status: "error", errorCode: "REALTIME_BUS_CONNECT_FAILED" })
    expect(JSON.stringify(inspectRealtimeBus())).not.toContain("private details")
    await closeRealtimeBuses()

    const nextSubscription = Promise.withResolvers<void>()
    subscribe.mockImplementation(() => nextSubscription.promise)
    const nextBus = await useRealtimeBus(driver, options)
    const next = nextBus!.subscribe(() => {})
    expect(inspectRealtimeBus()).toMatchObject({ driver, status: "connecting" })
    expect(inspectRealtimeBus()).not.toHaveProperty("errorCode")
    nextSubscription.resolve()
    await next
    expect(inspectRealtimeBus()).toMatchObject({ driver, status: "connected" })
    await nextBus!.close()
    expect(inspectRealtimeBus()).toMatchObject({ driver, status: "closed" })
  })

  it("returns resolved driver, scope, namespace, config source label, and status without leaking URLs or secrets", () => {
    const redisSecret = "rediss://default:top-secret-redis-password@cache.internal.example:6379/0"
    const pgSecret = "postgres://admin:top-secret-pg-password@db.internal.example:5432/app"

    const redisStatus = inspectRealtimeBus("auto", {
      env: { REALTIME_NAMESPACE: "staging", REDIS_URL: redisSecret },
      namespace: "docs",
    })
    expect(redisStatus).toEqual({
      driver: "redis",
      scope: "shared",
      namespace: "staging",
      source: "REDIS_URL",
      status: "idle",
    })
    expect(JSON.stringify(redisStatus)).not.toContain("top-secret-redis-password")
    expect(JSON.stringify(redisStatus)).not.toContain("cache.internal.example")

    const kvStatus = inspectRealtimeBus("auto", {
      env: { KV_URL: redisSecret },
      namespace: "docs",
    })
    expect(kvStatus).toEqual({
      driver: "redis",
      scope: "shared",
      namespace: "docs",
      source: "KV_URL",
      status: "idle",
    })

    const pgStatus = inspectRealtimeBus("auto", {
      env: { REALTIME_POSTGRES_URL: pgSecret },
      namespace: "docs",
    })
    expect(pgStatus).toEqual({
      driver: "postgres",
      scope: "shared",
      namespace: "docs",
      source: "REALTIME_POSTGRES_URL",
      status: "idle",
    })
    expect(JSON.stringify(pgStatus)).not.toContain("top-secret-pg-password")
    expect(JSON.stringify(pgStatus)).not.toContain("db.internal.example")

    const defaultDbStatus = inspectRealtimeBus("auto", { database: true, env: {}, namespace: "docs" })
    expect(defaultDbStatus).toEqual({
      driver: "postgres",
      scope: "shared",
      namespace: "docs",
      source: "Default Database",
      status: "idle",
    })

    const memoryStatus = inspectRealtimeBus("auto", { env: {}, namespace: "docs" })
    expect(memoryStatus).toEqual({
      driver: "memory",
      scope: "in-process",
      namespace: "docs",
      source: "memory",
      status: "in-process",
    })
  })

  it("reports sanitized diagnostic error codes when bus configuration is invalid or missing", () => {
    const invalidPg = inspectRealtimeBus("auto", {
      env: { REALTIME_POSTGRES_URL: "mysql://admin:secret-pass@db.internal:3306/app" },
    })
    expect(invalidPg).toEqual({
      driver: null,
      scope: "in-process",
      namespace: "default",
      source: null,
      status: "error",
      errorCode: "REALTIME_INVALID_POSTGRES_URL",
    })
    expect(JSON.stringify(invalidPg)).not.toContain("secret-pass")

    const missingShared = inspectRealtimeBus("auto", { env: {}, shared: true })
    expect(missingShared).toEqual({
      driver: null,
      scope: "shared",
      namespace: "default",
      source: null,
      status: "error",
      errorCode: "REALTIME_MISSING_SHARED_BUS",
    })

    const missingExplicit = inspectRealtimeBus("redis", { env: {} })
    expect(missingExplicit).toEqual({
      driver: "redis",
      scope: "shared",
      namespace: "default",
      source: null,
      status: "error",
      errorCode: "REALTIME_MISSING_BUS_CONNECTION",
    })
  })

  it("tracks default startup config and live bus lifecycle across logRealtimeNodeDriver, useRealtimeBus, and closeRealtimeBuses", async () => {
    vi.stubEnv("REDIS_URL", "")
    vi.stubEnv("KV_URL", "")
    vi.stubEnv("REALTIME_POSTGRES_URL", "")
    vi.stubEnv("REALTIME_NAMESPACE", "")
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {})

    logRealtimeNodeDriver("auto", { database: true, namespace: "wiki" })
    expect(infoSpy).toHaveBeenCalledOnce()
    expect(inspectRealtimeBus()).toEqual({
      driver: "postgres",
      scope: "shared",
      namespace: "wiki",
      source: "Default Database",
      status: "idle",
    })

    let rejectDb!: (error: Error) => void
    const pendingDb = new Promise<{ default: { db: object } }>((_, reject) => { rejectDb = reject })
    const connecting = useRealtimeBus("auto", { databases: () => pendingDb, namespace: "wiki" })

    expect(inspectRealtimeBus()).toEqual({
      driver: "postgres",
      scope: "shared",
      namespace: "wiki",
      source: "Default Database",
      status: "connecting",
    })

    rejectDb(new Error("connect failed: postgres://user:leaked-secret@db.internal:5432/app"))
    await expect(connecting).rejects.toThrow("connect failed")

    const failedStatus = inspectRealtimeBus()
    expect(failedStatus).toEqual({
      driver: "postgres",
      scope: "shared",
      namespace: "wiki",
      source: "Default Database",
      status: "error",
      errorCode: "REALTIME_BUS_CONNECT_FAILED",
    })
    expect(JSON.stringify(failedStatus)).not.toContain("leaked-secret")

    await closeRealtimeBuses()
    expect(inspectRealtimeBus()).toEqual({
      driver: "postgres",
      scope: "shared",
      namespace: "wiki",
      source: "Default Database",
      status: "closed",
      errorCode: "REALTIME_BUS_CONNECT_FAILED",
    })

    const retryDb = Promise.withResolvers<{ default: { db: object } }>()
    const retry = useRealtimeBus("auto", { databases: () => retryDb.promise, namespace: "wiki" })
    expect(inspectRealtimeBus()).toMatchObject({ driver: "postgres", status: "connecting" })
    expect(inspectRealtimeBus()).not.toHaveProperty("errorCode")
    retryDb.reject(new Error("still unavailable"))
    await expect(retry).rejects.toThrow("still unavailable")
  })

  it("records invalid initial configuration without replacing a cached bus's status", async () => {
    await expect(useRealtimeBus("auto", { env: {}, shared: true }))
      .rejects.toMatchObject({ code: "REALTIME_MISSING_SHARED_BUS" })
    expect(inspectRealtimeBus()).toMatchObject({ status: "error", errorCode: "REALTIME_MISSING_SHARED_BUS" })

    await expect(useRealtimeBus("auto", { env: {}, namespace: "active" })).resolves.toBeUndefined()
    const active = inspectRealtimeBus()
    expect(active).toMatchObject({ driver: "memory", namespace: "active", status: "in-process" })
    await expect(useRealtimeBus("auto", { env: {}, namespace: "other" }))
      .rejects.toMatchObject({ code: "REALTIME_BUS_OPTIONS_CONFLICT" })
    await expect(useRealtimeBus("auto", { env: {}, shared: true }))
      .rejects.toMatchObject({ code: "REALTIME_MISSING_SHARED_BUS" })
    expect(inspectRealtimeBus()).toEqual(active)
  })
})

describe("useRealtimeBus() singleton options", () => {
  afterEach(async () => {
    await closeRealtimeBuses()
    resetTrackedRealtimeBusStatus()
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
