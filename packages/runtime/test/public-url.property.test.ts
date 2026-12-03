import fc from "fast-check"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { configuredPublicOrigins, resetPublicUrlAgentNames, resolvePublicUrl } from "../src/public-url.ts"

import type { PublicUrlConfig } from "../src/public-url.ts"

const origins = ["https://shop.example.com", "https://a.example.com", "https://b.example.com:8443", "http://localhost:3000"]
const hosts = [...origins, "https://attacker.example", "http://10.0.0.5", "http://172.16.4.2:8080", "http://192.168.1.9", "http://internal", "http://app.internal", "http://api.default.svc", "http://127.0.0.1"]
const agents = ["bot", "helper", "support"]

const config: fc.Arbitrary<PublicUrlConfig> = fc.oneof(
  fc.constantFrom(...origins).map(url => ({ url })),
  fc.dictionary(fc.constantFrom(...agents), fc.constantFrom(...origins), { minKeys: 1, maxKeys: 3 }).map(map => ({ agents: map })),
)

describe("resolvePublicUrl() properties", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", undefined)
    vi.stubEnv("VITEHUB_PUBLIC_URL", undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    resetPublicUrlAgentNames()
  })

  it("never takes the origin from the request Host when publicUrl is set (#4293, #5160)", () => {
    const options = fc.record({
      agentName: fc.option(fc.constantFrom(...agents, "other"), { nil: undefined }),
      configuredOnly: fc.boolean(),
      request: fc.option(fc.tuple(fc.constantFrom(...hosts), fc.constantFrom("/", "/api/chat", "/_vitehub")).map(([origin, path]) => ({ url: `${origin}${path}` })), { nil: undefined }),
    })
    fc.assert(fc.property(config, options, (publicUrl, call) => {
      vi.stubGlobal("__VITEHUB_PUBLIC_URL__", publicUrl)
      const configured = publicUrl.url ? [publicUrl.url] : [...new Set(Object.values(publicUrl.agents ?? {}))]
      expect(configuredPublicOrigins()).toEqual(configured)
      const resolved = resolvePublicUrl(call)
      if (resolved !== undefined) expect(configured).toContain(resolved)
      if (configured.length === 1 && call.request) expect(resolved).toBe(configured[0])
    }), propertyRuns())
  })
})
