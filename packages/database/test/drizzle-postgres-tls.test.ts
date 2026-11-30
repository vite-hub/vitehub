import { pgTable, serial } from "drizzle-orm/pg-core"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineDatabase } from "../src/definition.ts"

const pools = vi.hoisted(() => [] as unknown[])

vi.mock("drizzle-orm/postgres/client/node", async (importOriginal) => {
  const original = await importOriginal<typeof import("drizzle-orm/postgres/client/node")>()
  return {
    ...original,
    createPool: (config: Parameters<typeof original.createPool>[0]) => {
      pools.push(config)
      return original.createPool(config)
    },
  }
})

afterEach(() => {
  pools.length = 0
  vi.unstubAllEnvs()
})

async function poolConfig(url: string | undefined, env: Record<string, string> = {}) {
  for (const name of ["PGSSL", "PGHOST", "PGUSER", "PGUSERNAME"]) vi.stubEnv(name, env[name])
  const { createDrizzlePostgresDatabase } = await import("../src/runtime/drizzle-postgres.ts")
  const definition = defineDatabase({ dialect: "postgresql", driver: "drizzle-postgres", schema: { notes: pgTable("notes", { id: serial("id").primaryKey() }) } })
  const db = createDrizzlePostgresDatabase({ ...definition, name: "default", ...url !== undefined && { connection: { url } } }, { binding: "HYPERDRIVE" })
  const client: unknown = db.$client
  expect(client).toBeDefined()
  await (client as { end: () => Promise<void> }).end()
  return pools.at(-1) as { ssl?: unknown }
}

describe("driver: \"drizzle-postgres\" TLS", () => {
  it("encrypts when PGSSL asks for TLS, like postgres.js", async () => {
    expect((await poolConfig(undefined, { PGHOST: "db.example", PGSSL: "require" })).ssl).toBe("require")
    expect((await poolConfig("postgres://app@db.example/app", { PGSSL: "require" })).ssl).toBe("require")
  })

  it("verifies the certificate when the URL asks for it, like postgres.js", async () => {
    expect((await poolConfig("postgres://app@db.example/app?sslmode=require&sslrootcert=system")).ssl).toBe("verify-full")
    expect((await poolConfig("postgres://app@db.example/app?sslmode=verify-ca")).ssl).toBe("verify-full")
    expect((await poolConfig("postgres://app@db.example/app?ssl=true")).ssl).toBe("verify-full")
  })

  it("keeps the URL setting over PGSSL, and encrypts without verification for sslmode=require", async () => {
    expect((await poolConfig("postgres://app@db.example/app?sslmode=disable", { PGSSL: "require" })).ssl).toBe(false)
    expect((await poolConfig("postgres://app@db.example/app?sslmode=require")).ssl).toBe("require")
    expect((await poolConfig("postgres://app@db.example/app")).ssl).toBe(false)
  })

  it("keeps the last URL value and ignores an empty sslmode, like postgres.js", async () => {
    expect((await poolConfig("postgres://app@db.example/app?sslmode=disable&sslmode=verify-full")).ssl).toBe("verify-full")
    expect((await poolConfig("postgres://app@db.example/app?sslmode=&ssl=true")).ssl).toBe("verify-full")
  })

  it("does not disable TLS for PGSSL values that postgres.js treats as verification", async () => {
    expect((await poolConfig("postgres://app@db.example/app", { PGSSL: "false" })).ssl).toBe("verify-full")
    expect((await poolConfig("postgres://app@db.example/app?sslmode=Require")).ssl).toBe("verify-full")
  })
})
