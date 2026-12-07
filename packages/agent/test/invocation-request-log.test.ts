import { describe, expect, it, vi } from "vitest"

import { agentInvocationId, bindAgentInvocations } from "../src/invocations.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/server.ts"
import { createRuntimeRequest } from "../src/server/route-support.ts"

function hostRequest() {
  const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const request = Object.assign(new Request("https://shop.example/api/agents/support/chat", { method: "POST" }), { context: { log } })
  return { log, request }
}

function bind(request: Request | undefined, runId: string) {
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  return bindAgentInvocations(invocations, { memo: vi.fn(), ...(request ? { request } : {}), run: { runId }, runtime: "unknown", waitUntil: () => {} }, { agentName: "support" })
}

describe("the wide event of a request that invokes an Agent", () => {
  it("names the Invocation once, also when the Agent reads a copy of the host Request", async () => {
    const { log, request } = hostRequest()
    const copy = createRuntimeRequest(request, "{}")

    const journal = await bind(copy, "run-1")
    await bind(copy, "run-1")

    expect(journal?.id).toBe(await agentInvocationId("run-1", "support"))
    expect(log.set.mock.calls).toEqual([[{ agent: { invocations: 1, invocationIds: [journal?.id] } }]])
  })

  it("sets nothing without a request log", async () => {
    const { log } = hostRequest()

    await bind(new Request("https://shop.example/api/agents/support/chat"), "run-2")
    await bind(undefined, "run-3")

    expect(log.set).not.toHaveBeenCalled()
  })
})
