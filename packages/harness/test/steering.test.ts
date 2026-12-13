import assert from "node:assert/strict"
import { test } from "vitest"
import { steerAcp } from "../src/index.ts"

test("steering only accepts input injected into an active turn", async () => {
  for (const [outcome, expected] of [["injected", "accepted"], ["promptRequired", "unsupported"], ["startedNewTurn", "unavailable"]]) {
    const result = await steerAcp(async (method, params) => {
      assert.equal(method, "_session/steering")
      assert.deepEqual(params, {
        _meta: { steering: { idleBehavior: "promptRequired" } },
        sessionId: "session",
        prompt: [{ type: "text", text: "follow up" }],
      })
      return { outcome }
    }, "session", "follow up")
    assert.equal(result, expected)
  }
})
