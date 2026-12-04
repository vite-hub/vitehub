import { expect, it } from "vitest"

import { channelAdapter, telegram } from "../src/channels.ts"

it("reports telegram() with webhookSecret and webhooks with a code and a fix", () => {
  expect(() => telegram({ webhookSecret: "secret", webhooks: true } as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0373",
    fix: expect.stringContaining("webhookSecret or webhooks"),
  }))
})

it("reports channelAdapter() without a kind with a code and a fix", () => {
  expect(() => channelAdapter(" " as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0371",
    fix: expect.stringContaining("channelAdapter()"),
  }))
})
