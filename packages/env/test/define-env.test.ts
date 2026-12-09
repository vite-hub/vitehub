import { afterEach, describe, expect, it, vi } from "vitest"

import { env } from "../src/core/declarations.ts"
import { validateEnvConfigShape } from "../src/core/resolve.ts"
import { defineEnv } from "../src/define-env.ts"
import { createEnvTypes } from "../src/vite.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("defineEnv()", () => {
  const appEnv = defineEnv({
    prefix: false,
    server: {
      accessToken: env({ secret: true, source: env.source("DEFINE_ENV_TOKEN") }),
      limits: { perHour: env.number({ default: 60, source: env.source("DEFINE_ENV_PER_HOUR") }) },
    },
  })

  it("is the plugin options, so the build reads the same declarations", () => {
    expect(Object.keys(appEnv)).toEqual(["prefix", "server"])
    expect(() => validateEnvConfigShape(appEnv, "vite")).not.toThrow()
    expect(createEnvTypes(appEnv, { prefix: appEnv.prefix })).toContain("\"perHour\": number")
  })

  it("reads the current host values on each call", () => {
    vi.stubEnv("DEFINE_ENV_TOKEN", "first")
    expect(appEnv.useServerEnv().accessToken.unseal()).toBe("first")
    expect(appEnv.useServerEnv().limits.perHour).toBe(60)
    vi.stubEnv("DEFINE_ENV_TOKEN", "second")
    vi.stubEnv("DEFINE_ENV_PER_HOUR", "5")
    expect(appEnv.useServerEnv().accessToken.unseal()).toBe("second")
    expect(appEnv.useServerEnv().limits.perHour).toBe(5)
  })

  it("throws ENV_REQUIRED_MISSING with the variable name", () => {
    vi.stubEnv("DEFINE_ENV_TOKEN", "")
    expect(() => appEnv.useServerEnv()).toThrow(expect.objectContaining({ code: "ENV_REQUIRED_MISSING", details: expect.objectContaining({ names: ["DEFINE_ENV_TOKEN"] }) }))
  })

  it("directs mixed definitions with an env-backed schema module to the generated reader", () => {
    const mixed = defineEnv({ server: { port: env.number({ default: 80 }), label: env({ optional: true, schema: env.schemaFrom("./schema.ts") }) } })
    expect(() => mixed.useServerEnv()).toThrow(expect.objectContaining({
      cause: expect.objectContaining({ message: expect.stringContaining("Use the generated useServerEnv() for this whole definition") }),
      code: "ENV_DECLARATION_INVALID",
    }))
  })
})
