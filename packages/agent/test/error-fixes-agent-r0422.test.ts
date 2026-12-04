import { expect, it } from "vitest"

import { defineAgent } from "../src/index.ts"

it("reports an Agent name longer than 512 characters with a code and a fix", () => {
  expect(() => defineAgent({ name: "a".repeat(513), driver: { run: () => "ok" } })).toThrow(expect.objectContaining({
    code: "AGENT_R0430",
    fix: expect.stringContaining("defineAgent({ name })"),
  }))
})

it("reports a driver with both model and run with a code and a fix", () => {
  expect(() => defineAgent({ driver: { model: "openai/gpt-5.1-mini", run: () => "ok" } as never })).toThrow(expect.objectContaining({
    code: "AGENT_R0493",
    fix: expect.stringContaining("driver.model, driver.run, or driver.ask"),
  }))
})

it("reports a driver capacity without a positive concurrency with a code and a fix", () => {
  expect(() => defineAgent({ driver: { run: () => "ok", capacity: { concurrency: 0 } } as never })).toThrow(expect.objectContaining({
    code: "AGENT_R0456",
    fix: expect.stringContaining("driver.capacity.concurrency"),
  }))
})
