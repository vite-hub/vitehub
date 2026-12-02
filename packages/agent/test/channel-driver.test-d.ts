import { describe, expectTypeOf, it } from "vitest"

import { claudeCodeDriver, codexDriver, defineAgent } from "../src/index.ts"
import { channelAdapter, teams } from "../src/channels.ts"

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
})
