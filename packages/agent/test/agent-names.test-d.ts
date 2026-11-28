import { describe, expectTypeOf, it } from "vitest"

import { useAgent, type AgentClient, type ViteHubAgentName } from "../src/vue.ts"

import type { AgentNameIn } from "../src/agent-names.ts"

describe("Agent names", () => {
  it("accepts any name before ViteHub writes the generated types", () => {
    expectTypeOf<ViteHubAgentName>().toEqualTypeOf<string>()
    expectTypeOf(useAgent).parameter(0).toEqualTypeOf<string>()
  })

  it("accepts only the discovered names once the registry has them", () => {
    interface Registry { assistant: true, support: true }
    expectTypeOf<AgentNameIn<Registry>>().toEqualTypeOf<"assistant" | "support">()
    expectTypeOf<"asistant">().not.toExtend<AgentNameIn<Registry>>()
  })

  it("accepts a configuration-driven name in an Agent client", () => {
    expectTypeOf<{ name: string }>().toExtend<AgentClient>()
  })
})
