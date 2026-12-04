import { expect, it } from "vitest"

import { inputCommands } from "../src/capabilities/input-commands.ts"

import { title } from "../src/capabilities/title.ts"

it("reports title() with a timeoutMs of 0 with a code and a fix", () => {
  expect(() => title({ timeoutMs: 0 })).toThrow(expect.objectContaining({
    code: "AGENT_R0926",
    fix: expect.stringContaining("title({ timeoutMs })"),
  }))
})

it("reports title() with an empty model with a code and a fix", () => {
  expect(() => title({ model: "" })).toThrow(expect.objectContaining({
    code: "AGENT_R0925",
    fix: expect.stringContaining("title({ model })"),
  }))
})

it("reports inputCommands() with a debug value that is not a boolean with a code and a fix", () => {
  expect(() => inputCommands({ debug: "yes" } as never)).toThrow(expect.objectContaining({
    code: "AGENT_R1034",
    fix: expect.stringContaining("inputCommands({ debug })"),
  }))
})
