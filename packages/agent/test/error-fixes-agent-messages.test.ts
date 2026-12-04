import { expect, it } from "vitest"

import { deserializeMessages, validateMessage } from "../src/messages.ts"

it("reports an unsupported serialized messages payload with a code and a fix", () => {
  expect(() => deserializeMessages("{}")).toThrow(expect.objectContaining({
    code: "AGENT_R0667",
    fix: expect.stringContaining("serializeMessages()"),
  }))
})

it("reports a message with an unknown role with a code and a fix", () => {
  expect(() => validateMessage({ id: "m1", role: "robot", parts: [] } as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0652",
    fix: expect.stringContaining("\"tool\""),
  }))
})

it("reports an image part without an image media type with a code and a fix", () => {
  expect(() => validateMessage({ id: "m1", role: "user", parts: [{ type: "image", mediaType: "text/plain", data: "x" }] } as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0661",
    fix: expect.stringContaining("image/*"),
  }))
})
