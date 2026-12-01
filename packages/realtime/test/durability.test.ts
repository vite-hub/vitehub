import { describe, expect, it } from "vitest"
import { checkDurability } from "@vite-hub/runtime/durability"

import { realtimeDurability } from "../src/durability.ts"

import type { DurabilityContext } from "@vite-hub/runtime/durability"

function context(env: Record<string, string | undefined> = {}): DurabilityContext {
  return { env, find: () => undefined }
}

describe("realtimeDurability", () => {
  it("keeps an explicit driver", () => {
    expect(realtimeDurability({ driver: "cloudflare" }, context())).toMatchObject([{ store: "cloudflare", scope: "shared" }])
    expect(realtimeDurability({ driver: "redis" }, context())).toMatchObject([{ store: "redis", scope: "shared" }])
    expect(realtimeDurability({ driver: "postgres" }, context())).toMatchObject([{ store: "postgres", scope: "shared" }])
    expect(realtimeDurability({ driver: "memory" }, context({ REDIS_URL: "redis://cache" }))).toMatchObject([{ store: "memory", scope: "process" }])
  })

  it.each(["auto", "node"])("picks the %s driver at boot", (driver) => {
    expect(realtimeDurability({ driver, postgresDatabase: true }, context({ REDIS_URL: "redis://cache", KV_URL: "rediss://upstash", REALTIME_POSTGRES_URL: "postgres://db" }))).toMatchObject([{ store: "redis", reason: expect.stringContaining("REDIS_URL") }])
    expect(realtimeDurability({ driver }, context({ REALTIME_POSTGRES_URL: "postgres://db" }))).toMatchObject([{ store: "postgres", reason: expect.stringContaining("REALTIME_POSTGRES_URL") }])
    expect(realtimeDurability({ driver, postgresDatabase: true }, context())).toMatchObject([{ store: "postgres", reason: expect.stringContaining("Default Database") }])
    expect(realtimeDurability({ driver }, context({ KV_URL: "https://upstash.example" }))).toMatchObject([{ store: "memory", scope: "process" }])
  })

  it("allows a multi-instance Node server to start with only a Redis KV_URL", () => {
    const env = { KV_URL: "rediss://upstash", VITEHUB_INSTANCES: "2" }
    const reports = realtimeDurability({ driver: "node" }, context(env))
    expect(reports).toMatchObject([{ store: "redis", reason: expect.stringContaining("KV_URL") }])
    expect(checkDurability(reports, { env, log: false }).problems).toEqual([])
  })
})
