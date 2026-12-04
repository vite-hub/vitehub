import { expect, it } from "vitest"

import { createCloudflareAgentState } from "../src/state/providers/cloudflare.ts"

import { createLibsqlAgentState, createSqliteAgentState } from "../src/state/sqlite.ts"

it("reports createLibsqlAgentState() without url or client with a code and a fix", () => {
  expect(() => createLibsqlAgentState({})).toThrow(expect.objectContaining({
    code: "AGENT_R0852",
    fix: expect.stringContaining("createLibsqlAgentState()"),
  }))
})

it("reports createSqliteAgentState() without a driver with a code and a fix", () => {
  expect(() => createSqliteAgentState({} as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0850",
    fix: expect.stringContaining("driver"),
  }))
})

it("reports createCloudflareAgentState() without its Durable Object binding with a code and a fix", () => {
  expect(() => createCloudflareAgentState({} as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0847",
    fix: expect.stringContaining("CHAT_STATE"),
  }))
})
