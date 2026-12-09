import { describe, expectTypeOf, it } from "vitest"
import { z } from "zod"

import { claudeCodeDriver, codexDriver, defineAgent } from "../src/index.ts"
import { channelAdapter } from "../src/channels.ts"
import { teams } from "@vite-hub/channels/adapters"

describe("Channel Driver types", () => {
  it("accepts the Drivers that the Agent accepts", () => {
    const agent = defineAgent({
      channels: {
        hook: channelAdapter("hook", { driver: claudeCodeDriver({ model: "claude-opus-5-5" }) }),
        teams: teams({ driver: claudeCodeDriver({ model: "claude-opus-5-5" }) }),
      },
      driver: codexDriver(),
    })

    expectTypeOf(agent.channels?.teams?.driver).not.toBeAny()
  })

  it("rejects a Driver that is not an Agent Driver", () => {
    // @ts-expect-error A Channel Driver is an Agent Driver.
    teams({ driver: 42 })
  })

  it("keeps shared finish hooks typed to the Agent output contract", () => {
    const channels = { teams: teams({ driver: { output: { schema: z.number() }, run: () => 42 } }) }
    const settings = { channels, driver: { model: "openai/gpt-5.4", output: { schema: z.object({ answer: z.string() }) } } }
    const defineWithDistinctSchemas = () => defineAgent({
      ...settings,
      hooks: { "agent:finish": ({ result }) => {
        expectTypeOf(result).toEqualTypeOf<{ answer: string } | undefined>()
      } },
    })
    expectTypeOf(defineWithDistinctSchemas).returns.not.toBeAny()
  })
})
