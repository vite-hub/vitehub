import { anthropic } from "@vite-hub/gateways"
import { describe, expectTypeOf, it } from "vitest"

import { claudeCodeDriver } from "../src/index.ts"

describe("gateway key list", () => {
  it("accepts a list of optional Server Env resolvers", () => {
    const useServerEnv = (): { anthropic: { apiKey1?: string, apiKey2?: string, apiKey3?: string } } => ({ anthropic: {} })
    const anthropicKeys = (["apiKey1", "apiKey2", "apiKey3"] as const).map(name => () => useServerEnv().anthropic[name])
    const claude = claudeCodeDriver({ model: "claude-opus-5-5", gateway: anthropic({ apiKey: anthropicKeys }) })
    expectTypeOf(claude).not.toBeAny()
  })
})
