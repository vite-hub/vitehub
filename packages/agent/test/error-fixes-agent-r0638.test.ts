import { expect, it } from "vitest"

import { defineAgent } from "../src/index.ts"

import { defineAgentRunEvents } from "../src/run-events.ts"

import { createProcessAgentCapacity } from "../src/runtime/process.ts"

it("reports duplicate Agent Invoker Profile ids with a code and a fix", () => {
  expect(() => defineAgent({
    driver: { run: () => "ok" },
    invoker: { profiles: [{ id: "support", kind: "support", label: "Support" }, { id: "support", kind: "support", label: "Support" }] },
  })).toThrow(expect.objectContaining({
    code: "AGENT_R0640",
    fix: expect.stringContaining("defineAgent({ invoker: { profiles } })"),
  }))
})

it("reports createProcessAgentCapacity() without a positive concurrency with a code and a fix", () => {
  expect(() => createProcessAgentCapacity({ concurrency: 0 })).toThrow(expect.objectContaining({
    code: "AGENT_R0732",
    fix: expect.stringContaining("createProcessAgentCapacity({ concurrency })"),
  }))
})

it("reports defineAgentRunEvents() without a store with a code and a fix", () => {
  expect(() => defineAgentRunEvents({} as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0730",
    fix: expect.stringContaining("defineAgentRunEvents()"),
  }))
})
