import { expect, it } from "vitest"

import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"

import { createLibsqlAgentInvocationStore } from "../src/invocations/sqlite.ts"

it("reports defineAgentInvocations() with an invalid storeTimeoutMs with a code and a fix", () => {
  expect(() => defineAgentInvocations({ storeTimeoutMs: 0, store: createMemoryAgentInvocationStore() })).toThrow(expect.objectContaining({
    code: "AGENT_R0624",
    fix: expect.stringContaining("storeTimeoutMs"),
  }))
})

it("reports a SQLite Agent Invocation store without url or client with a code and a fix", () => {
  expect(() => createLibsqlAgentInvocationStore({})).toThrow(expect.objectContaining({
    code: "AGENT_R0633",
    fix: expect.stringContaining("url or a client"),
  }))
})

it("reports an Agent Invocation list() limit of 0 with a code and a fix", async () => {
  const store = createMemoryAgentInvocationStore()
  await expect((async () => await store.list({ limit: 0 }))()).rejects.toMatchObject({
    code: "AGENT_R0618",
    fix: expect.stringContaining("limit"),
  })
})
