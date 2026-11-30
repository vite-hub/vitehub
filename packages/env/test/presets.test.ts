import { afterEach, describe, expect, it, vi } from "vitest"

import { SecretEnv, typesafeEnv } from "../src/index.ts"
import { resolveServerEnv } from "../src/server.ts"
import { createRuntimeRegistry } from "../src/core/resolve.ts"
import { describeServerEnv } from "../src/server.ts"

import { cloudflareRequest } from "./cloudflare-request.ts"

function resolveTypesafe(options: Parameters<typeof typesafeEnv>[0], env: Record<string, string>) {
  return resolveServerEnv(createRuntimeRegistry({ typesafe: typesafeEnv(options) }), cloudflareRequest(env)).typesafe
}

describe("typesafeEnv()", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("reads the TypeSafe API key and model", () => {
    vi.stubEnv("TYPESAFE_DEFAULT_MODEL", undefined)
    const typesafe = resolveTypesafe(undefined, { TYPESAFE_API_KEY: "ts-key" })

    expect(typesafe).toMatchObject({ model: "jev-latest" })
    expect(typesafe).toHaveProperty("apiKey", expect.any(SecretEnv))
    expect(resolveTypesafe({ model: "jev-2" }, { TYPESAFE_API_KEY: "ts-key", TYPESAFE_DEFAULT_MODEL: "jev-3" }))
      .toMatchObject({ model: "jev-3" })
  })

  it("leaves a missing TypeSafe API key for Jev to diagnose", () => {
    vi.stubEnv("TYPESAFE_API_KEY", undefined)
    expect(resolveTypesafe(undefined, {})).toMatchObject({ apiKey: undefined })
  })

  it("describes the declarations without values", () => {
    const registry = createRuntimeRegistry({ typesafe: typesafeEnv() })

    expect(describeServerEnv(registry).entries).toEqual([
      { path: "env.server.typesafe.apiKey", names: ["VITEHUB_TYPESAFE_API_KEY", "TYPESAFE_API_KEY"], source: "env", secret: true, required: false, hasDefault: false, type: "string", description: "TypeSafe API key for Jev questions, such as the ask() of an Agent." },
      { path: "env.server.typesafe.model", names: ["VITEHUB_TYPESAFE_MODEL", "TYPESAFE_DEFAULT_MODEL"], source: "env", secret: false, required: true, hasDefault: true, type: "string", description: "Jev model that answers ask()." },
    ])
  })
})
