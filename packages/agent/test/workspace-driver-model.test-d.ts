import { describe, expectTypeOf, it } from "vitest"
import { z } from "zod"

import { defineAgent, runAgent } from "../src/index.ts"
import type { AgentInvocationContextStore, AgentModelInput } from "../src/types.ts"

describe("defineAgent with an inline Workspace", () => {
  it("types the driver.model resolver context", () => {
    defineAgent({
      driver: {
        model: (resolver) => {
          expectTypeOf(resolver.context).toEqualTypeOf<AgentInvocationContextStore>()
          return "openai/gpt-5" satisfies AgentModelInput
        },
      },
      workspace: { mode: "write" },
    })
  })

  it("keeps the driver output type", () => {
    const agent = defineAgent({
      driver: { model: "openai/gpt-5", output: { schema: z.object({ answer: z.string() }) } },
      workspace: { mode: "read" },
    })
    const result = runAgent(agent, { prompt: "Hi" })
    expectTypeOf<NonNullable<Awaited<typeof result>[1]>["output"]>().toEqualTypeOf<{ answer: string } | undefined>()
  })

  it("rejects a driver that sets both model and run", () => {
    // @ts-expect-error A model driver cannot also set run.
    defineAgent({ driver: { model: "openai/gpt-5", run: async () => ({ text: "x" }) }, workspace: { mode: "read" } })
  })
})
