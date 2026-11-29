import { afterEach, describe, expect, it, vi } from "vitest"

import { env } from "../src/core/declarations.ts"
import { createRuntimeRegistry } from "../src/core/resolve.ts"
import { warnMissingServerEnv } from "../src/server.ts"
import { cloudflareRequest } from "./cloudflare-request.ts"

function registry() {
  return createRuntimeRegistry({
    github: { token: env({ secret: true, source: env.source("START_CHECK_GITHUB_TOKEN") }) },
    stripe: { key: env({ secret: true, source: env.source("START_CHECK_STRIPE_KEY") }) },
    region: env({ default: "eu", source: env.source("START_CHECK_REGION") }),
    webhook: env({ optional: true, source: env.source("START_CHECK_WEBHOOK") }),
    vault: env({ secret: true, source: env.provider("vault", "db/password") }),
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("warnMissingServerEnv", () => {
  it("logs one warning that names each missing required value, its variables, and the fix", () => {
    vi.stubEnv("START_CHECK_STRIPE_KEY", "")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(warnMissingServerEnv(registry())).toEqual([
      { names: ["VITEHUB_GITHUB_TOKEN", "START_CHECK_GITHUB_TOKEN"], path: "env.server.github.token" },
      { names: ["VITEHUB_STRIPE_KEY", "START_CHECK_STRIPE_KEY"], path: "env.server.stripe.key" },
    ])
    expect(warn).toHaveBeenCalledOnce()
    const message = String(warn.mock.calls[0]![0])
    expect(message).toContain("ENV_SERVER_VALUES_MISSING")
    expect(message).toContain("env.server.github.token (set VITEHUB_GITHUB_TOKEN or START_CHECK_GITHUB_TOKEN), env.server.stripe.key (set VITEHUB_STRIPE_KEY or START_CHECK_STRIPE_KEY)")
    expect(message).toContain("wrangler secret put <NAME>")
    expect(message).not.toContain("env.server.region")
    expect(message).not.toContain("env.server.webhook")
    expect(message).not.toContain("env.server.vault")
  })

  it("logs nothing when every required value is set", () => {
    vi.stubEnv("START_CHECK_GITHUB_TOKEN", "ghp_secret_value")
    vi.stubEnv("START_CHECK_STRIPE_KEY", "sk_secret_value")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(warnMissingServerEnv(registry())).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it("names and resolves an explicit non-canonical host variable", () => {
    const registry = createRuntimeRegistry({ token: env({ source: env.source("START-CHECK-TOKEN", { canonical: false }) }) })
    vi.stubEnv("START-CHECK-TOKEN", "")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(warnMissingServerEnv(registry)).toEqual([{ names: ["START-CHECK-TOKEN"], path: "env.server.token" }])
    expect(warn.mock.calls[0]?.[0]).toContain('env.server.token (set "START-CHECK-TOKEN")')
    vi.stubEnv("START-CHECK-TOKEN", "set")
    expect(warnMissingServerEnv(registry)).toEqual([])
  })

  it("reads Cloudflare bindings from the request and never logs a value", () => {
    vi.stubEnv("START_CHECK_STRIPE_KEY", "")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const event = cloudflareRequest({ START_CHECK_GITHUB_TOKEN: "ghp_binding_value" })
    expect(warnMissingServerEnv(registry(), event)).toEqual([{ names: ["VITEHUB_STRIPE_KEY", "START_CHECK_STRIPE_KEY"], path: "env.server.stripe.key" }])
    expect(String(warn.mock.calls[0]![0])).not.toContain("ghp_binding_value")
  })
})
