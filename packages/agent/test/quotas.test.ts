import { createClient } from "@libsql/client"
import { defineQuotas, quotas as plans } from "@vite-hub/quotas"
import { quotasTables } from "@vite-hub/quotas/database"
import { installQuotas } from "@vite-hub/quotas/runtime"
import { drizzle } from "drizzle-orm/libsql"
import { beforeEach, expect, it, vi } from "vitest"

import { capabilityFinishDeliveryReminderSymbol, capabilityInvocationStartSymbol } from "../src/capability-runtime.ts"
import { quotas } from "../src/capabilities.ts"
import { usage } from "../src/capabilities/usage.ts"
import { combineCallRecords, isAsyncIterable, sumCallUsage } from "../src/agent-output.ts"
import { isUIMessageStreamResult } from "../src/stream-output.ts"
import { defineChatCapability } from "../src/chat-trigger.ts"
import { createChannelChatRouteHandler } from "../src/server/internal.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/server.ts"
import { runAgentWorkflowDefinition } from "../src/runtime/workflow.ts"
import { defineAgent, defineCapability } from "../src/index.ts"
import { runAgentInline, runAgentWithContext, streamAgentInline } from "../src/internal/agent-run.ts"

const runtime = { memo: vi.fn(), runtime: "unknown" as const, runtimeConfig: {}, waitUntil: vi.fn() }
const input = { context: { invoker: { id: "alice", kind: "authUser" } } }
const limits = { runs: "agentRuns", tokens: { meter: "agentTokens", reserve: 100 } }

let client: ReturnType<typeof createClient>

beforeEach(async () => {
  client = createClient({ url: ":memory:" })
  await client.executeMultiple(quotasTables.join(";"))
  const db = drizzle({ client })
  installQuotas(defineQuotas({
    meters: { agentRuns: { per: "day" }, agentTokens: { per: "month" } },
    plans: { free: { agentRuns: 1, agentTokens: 200 } },
    plan: () => "free",
  }), { useDatabase: () => ({ db }) })
  return async () => {
    const { rows } = await client.execute("SELECT id FROM vitehub_quota_holds")
    client.close()
    expect(rows).toHaveLength(0)
  }
})

async function counts(subject = "alice") {
  const [error, state] = await plans.read(subject)
  if (error) throw error
  return [state.meters.agentRuns.used, state.meters.agentTokens.used]
}

it("reserves both meters before concurrent calls and commits the reported tokens", async () => {
  const run = vi.fn(() => ({ text: "ok", usage: { totalTokens: 12 } }))
  const start = vi.fn(() => {})
  const observer = Object.assign(defineCapability({ id: "observer" }), { [capabilityInvocationStartSymbol]: start })
  const agent = defineAgent({ capabilities: [observer, quotas(limits)], driver: { run } })
  const results = await Promise.allSettled([runAgentWithContext(agent, runtime, input), runAgentWithContext(agent, runtime, input)])
  expect(results).toContainEqual(expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ code: "QUOTAS_EXCEEDED", status: 429 }) }))
  expect(start).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledOnce()
  expect(await counts()).toEqual([1, 12])
})

it("rejects ambiguous meters and invalid estimates", () => {
  expect(() => quotas({ ...limits, runs: limits.tokens.meter })).toThrow()
  expect(() => quotas({ tokens: { ...limits.tokens, reserve: 0 } })).toThrow()
})

it("releases both meters when the provider fails without reporting usage", async () => {
  const run = () => { throw new Error("failed") }
  for (const capability of [quotas({ runs: limits.runs }), quotas(limits)]) {
    const agent = defineAgent({ capabilities: [capability], driver: { run } })
    await expect(runAgentWithContext(agent, runtime, input)).rejects.toThrow("failed")
  }
  expect(await counts()).toEqual([0, 0])
})

it.each(["completed", "failed"])("keeps the %s Invocation when the Database refuses the quota commit", async (status) => {
  await client.execute("CREATE TRIGGER refuse_commit BEFORE INSERT ON vitehub_quota_usage BEGIN SELECT RAISE(ABORT, 'alice'); END")
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  const agent = defineAgent({
    capabilities: [quotas(limits)],
    driver: { run: () => ({ text: "ok", usage: { totalTokens: 7 } }) },
    hooks: { "agent:finish"() { if (status === "failed") throw new Error("finish failed") } },
    invocations,
    name: "metered",
    runtime: false,
  })
  try {
    const result = runAgentWithContext(agent, { ...runtime, run: { runId: "commit" } }, input)
    if (status === "failed") await expect(result).rejects.toThrow("finish failed")
    else await expect(result).resolves.toMatchObject({ text: "ok" })
    expect((await invocations.list()).invocations).toMatchObject([{ status }])
    expect(warn.mock.calls).toEqual([["[vitehub] Could not settle the Agent quota. The hold will expire."]])
    expect((await client.execute("SELECT id FROM vitehub_quota_holds")).rows).toHaveLength(1)
  }
  finally {
    warn.mockRestore()
    await client.execute("DELETE FROM vitehub_quota_holds")
  }
})

it("charges the estimate on abort without reported usage", async () => {
  const controller = new AbortController()
  const agent = defineAgent({
    capabilities: [quotas(limits)],
    driver: { run() {
      controller.abort()
      throw controller.signal.reason
    } },
  })
  await expect(runAgentWithContext(agent, runtime, { ...input, abortSignal: controller.signal })).rejects.toThrow()
  expect(await counts()).toEqual([0, 100])
})

it("reports the reset time and retry delay through the chat route", async () => {
  const run = vi.fn(() => "ok")
  const agent = defineAgent({
    capabilities: [defineChatCapability(), quotas({ runs: "agentRuns", subject: () => "alice" })],
    driver: { run },
  })
  await runAgentWithContext(agent, runtime, input)
  const handler = createChannelChatRouteHandler(agent, {})
  const response = await handler(new Request("https://example.com/chat", {
    body: JSON.stringify({ id: "chat", messages: [{ id: "message", parts: [{ text: "hello", type: "text" }], role: "user" }] }),
    headers: { "content-type": "application/json" },
    method: "POST",
  }), { agentName: "support" })
  expect(response.status).toBe(429)
  const retryAfter = Number(response.headers.get("retry-after"))
  expect(retryAfter).toBeGreaterThan(0)
  expect(await response.json()).toMatchObject({
    code: "QUOTAS_EXCEEDED",
    details: { resetAt: expect.stringMatching(/T00:00:00\.000Z$/), retryAfter },
  })
  expect(run).toHaveBeenCalledOnce()
})

it("requires a user for anonymous and unlinked channel calls", async () => {
  const run = vi.fn(() => "ok")
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run } })
  for (const request of [{}, { context: { invoker: { id: "slack:U1", kind: "chat" } } }]) {
    await expect(runAgentWithContext(agent, runtime, request)).rejects.toMatchObject({ code: "AGENT_QUOTAS_SUBJECT_REQUIRED" })
  }
  expect(run).not.toHaveBeenCalled()
  await runAgentWithContext(agent, runtime, { context: { invoker: { id: "slack:U1", kind: "chat", meta: { authUserId: "alice" } } } })
  expect(await counts()).toEqual([1, 100])
})

it("does not reserve if a later input hook rejects the request", async () => {
  const subject = vi.fn(() => "alice")
  const agent = defineAgent({
    capabilities: [quotas({ ...limits, subject }), defineCapability({ id: "reject", input() { throw new Error("invalid input") } })],
    driver: { run: () => "ok" },
  })
  await expect(runAgentWithContext(agent, runtime, input)).rejects.toThrow("invalid input")
  expect(subject).not.toHaveBeenCalled()
  expect(await counts()).toEqual([0, 0])
})

it.each(["error", "abort", "finish"])("releases the run but counts reported tokens on %s", async (ending) => {
  const controller = new AbortController()
  const agent = defineAgent({
    capabilities: [quotas(limits)],
    driver: { run() {
      const usage = { inputTokens: 10, outputTokens: 4 }
      if (ending === "abort") controller.abort()
      if (ending !== "finish") throw Object.assign(new Error("driver failed"), { usage })
      return { text: "ok", usage }
    } },
    hooks: { "agent:finish"() { throw new Error("finish failed") } },
  })
  await expect(runAgentWithContext(agent, runtime, { ...input, abortSignal: controller.signal })).rejects.toThrow()
  expect(await counts()).toEqual([0, 14])
})

it.each([true, false])("settles an early stream close with usage reported: %s", async (reported) => {
  const agent = defineAgent({
    capabilities: [quotas(limits)],
    driver: { async *run() {
      if (reported) yield { type: "usage", usageRecord: { usage: { totalTokens: 7 } } }
      yield { type: "text", text: "more" }
    } },
  })
  const stream = await runAgentWithContext(agent, runtime, input)
  if (!isAsyncIterable(stream)) throw new Error("Expected an Agent stream")
  for await (const _chunk of stream) break
  expect(await counts()).toEqual([0, reported ? 7 : limits.tokens.reserve])
})

it("commits actual usage above the estimate after the hold expires", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    vi.setSystemTime(new Date("2026-03-10T12:00:00Z"))
    const agent = defineAgent({
      capabilities: [quotas({ tokens: limits.tokens, subject: async () => "alice" })],
      driver: { run() {
        vi.setSystemTime(new Date("2026-03-10T12:16:00Z"))
        return { text: "ok", usage: { totalTokens: 120 } }
      } },
    })
    await runAgentWithContext(agent, runtime, {})
    expect(await counts()).toEqual([0, 120])
  }
  finally {
    vi.useRealTimers()
  }
})

it("does not charge a completed Workflow again on redelivery", async () => {
  const run = vi.fn(() => ({ text: "ok", usage: { totalTokens: 18 } }))
  const agent = defineAgent({
    capabilities: [quotas({ ...limits, subject: () => "alice" })],
    driver: { run },
    invocations: defineAgentInvocations({ store: createMemoryAgentInvocationStore() }),
    name: "metered",
    runtime: false,
  })
  const attempt = { id: "metered-run", name: "metered", payload: { input: { prompt: "hello" } }, driver: "openworkflow" as const }
  await runAgentWorkflowDefinition(agent, attempt, runAgentInline)
  await runAgentWorkflowDefinition(agent, attempt, runAgentInline)
  expect(run).toHaveBeenCalledOnce()
  expect(await counts()).toEqual([1, 18])
})

it("releases the run when a stream inside a Driver result closes early", async () => {
  async function* chunks() {
    yield "first"
    yield "second"
  }
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ fullStream: chunks() }) } })
  const result = await runAgentWithContext(agent, runtime, input)
  if (!result || typeof result !== "object" || !("fullStream" in result) || !isAsyncIterable(result.fullStream)) throw new Error("Expected fullStream")
  for await (const _chunk of result.fullStream) break
  expect(await counts()).toEqual([0, 100])
})

it("counts each call when token formats differ", async () => {
  const calls = [{ usage: { totalTokens: 150 } }, { usage: { inputTokens: 3, outputTokens: 2 } }]
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ text: "ok", usageRecord: combineCallRecords(calls, sumCallUsage(calls.map(call => call.usage))) }) } })
  await runAgentWithContext(agent, runtime, input)
  expect(await counts()).toEqual([1, 155])
})

it("counts the first turn when a delivery reminder fails", async () => {
  const reminder = Object.assign(defineCapability({ id: "delivery" }), {
    [capabilityFinishDeliveryReminderSymbol]: {
      capabilityId: "delivery",
      tool: "send",
      next: () => ({ instruction: "Send the reply.", turn: 1, turns: 1 }),
    },
  })
  let first = true
  const agent = defineAgent({
    capabilities: [quotas(limits), reminder],
    driver: { run() {
      if (!first) throw new Error("reminder failed")
      first = false
      return { text: "ok", usage: { totalTokens: 12 } }
    } },
  })
  await expect(runAgentWithContext(agent, runtime, input)).rejects.toThrow("reminder failed")
  expect(await counts()).toEqual([0, 12])
})

it("keeps usage received before aborting a nested stream", async () => {
  const controller = new AbortController()
  async function* chunks() {
    yield { type: "usage", usageRecord: { usage: { totalTokens: 7 } } }
    yield { type: "text", text: "more" }
  }
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ fullStream: chunks() }) } })
  const result = await runAgentWithContext(agent, runtime, { ...input, abortSignal: controller.signal })
  if (!result || typeof result !== "object" || !("fullStream" in result) || !isAsyncIterable(result.fullStream)) throw new Error("Expected fullStream")
  const iterator = result.fullStream[Symbol.asyncIterator]()
  await iterator.next()
  controller.abort()
  await vi.waitFor(async () => expect(await counts()).toEqual([0, 7]))
})

it("charges the estimate when provider usage rejects", async () => {
  const run = () => ({ text: "ok", usage: Promise.reject(new Error("usage unavailable")) })
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run } })
  await runAgentWithContext(agent, runtime, input)
  expect(await counts()).toEqual([1, 100])
})

it("waits for a lazy fullStream before settling quotas", async () => {
  async function* chunks() {
    yield { type: "usage", usageRecord: { usage: { totalTokens: 7 } } }
  }
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ get fullStream() { return chunks() } }) } })
  const result = await runAgentWithContext(agent, runtime, input)
  if (!result || typeof result !== "object" || !("fullStream" in result) || !isAsyncIterable(result.fullStream)) throw new Error("Expected fullStream")
  for await (const _chunk of result.fullStream) {}
  expect(await counts()).toEqual([1, 7])
})

it.each(["stream", "fullStream"])("counts buffered usage when the caller closes %s event output early", async (property) => {
  async function* chunks() {
    yield { type: "usage", usageRecord: { usage: { totalTokens: 9 } } }
    yield { type: "text-delta", text: "first" }
    yield { type: "text-delta", text: "second" }
  }
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ [property]: chunks(), usageRecord: { model: "test-model" } }) } })
  const stream = await streamAgentInline(agent, runtime, input)
  if (!isAsyncIterable(stream)) throw new Error("Expected an Agent stream")
  for await (const _chunk of stream) break
  expect(await counts()).toEqual([0, 9])
})

it("counts settled deferred usage on a Driver failure", async () => {
  const agent = defineAgent({
    capabilities: [quotas(limits)],
    driver: { run() {
      throw Object.assign(new Error("driver failed"), { usageRecord: { model: "test-model" }, usage: Promise.resolve({ totalTokens: 11 }) })
    } },
  })
  await expect(runAgentWithContext(agent, runtime, input)).rejects.toThrow("driver failed")
  expect(await counts()).toEqual([0, 11])
})

it("retains token counts alongside metadata-only usage records", async () => {
  const run = () => ({ text: "ok", usageRecord: { model: "test-model" }, usage: { totalTokens: 150 } })
  await runAgentWithContext(defineAgent({ capabilities: [quotas(limits)], driver: { run } }), runtime, input)
  expect(await counts()).toEqual([1, 150])
})

it.each([true, false])("counts stream steps until a cumulative total arrives (early close %s)", async (early) => {
  async function* chunks() {
    yield { type: "finish-step", usage: { totalTokens: 150 } }
    yield { type: "finish-step", usage: { totalTokens: 5 } }
    yield { type: "usage", usageRecord: { model: "test-model" } }
    yield { type: "text-delta", text: "answer" }
    yield { type: "finish", totalUsage: { totalTokens: 160 } }
  }
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ fullStream: chunks() }) } })
  const stream = await streamAgentInline(agent, runtime, input)
  if (!isAsyncIterable(stream)) throw new Error("Expected an Agent stream")
  for await (const _chunk of stream) {
    if (early) break
  }
  expect(await counts()).toEqual(early ? [0, 155] : [1, 160])
})

it("charges all preserved UI steps when the reader cancels with a reason", async () => {
  const run = () => ({
    toUIMessageStream: () => new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "finish-step", usage: { totalTokens: 150 } })
        controller.enqueue({ type: "finish-step", usage: { totalTokens: 5 } })
      },
    }),
  })
  const result = await runAgentWithContext(defineAgent({ capabilities: [quotas(limits)], driver: { run } }), runtime, input)
  if (!isUIMessageStreamResult(result)) throw new Error("Expected a UI stream")
  const reader = result.toUIMessageStream().getReader()
  await reader.read()
  await reader.read()
  await reader.cancel("client disconnected")
  await vi.waitFor(async () => expect(await counts()).toEqual([0, 155]))
})

it("uses the cumulative finish total after an explicit usage event", async () => {
  async function* chunks() {
    yield { type: "usage", usageRecord: { usage: { totalTokens: 5 } } }
    yield { type: "finish", totalUsage: { totalTokens: 160 } }
  }
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ fullStream: chunks() }) } })
  const stream = await streamAgentInline(agent, runtime, input)
  if (!isAsyncIterable(stream)) throw new Error("Expected an Agent stream")
  const events: unknown[] = []
  for await (const event of stream) events.push(event)
  expect(events).toContainEqual(expect.objectContaining({ type: "finish" }))
  expect(await counts()).toEqual([1, 160])
})

it("charges cumulative Driver usage instead of the last step", async () => {
  const run = () => ({ text: "ok", usage: { totalTokens: 5 }, totalUsage: { totalTokens: 160 } })
  await runAgentWithContext(defineAgent({ capabilities: [quotas(limits)], driver: { run } }), runtime, input)
  expect(await counts()).toEqual([1, 160])
})

it("adds steps after an explicit usage snapshot on early close", async () => {
  async function* chunks() {
    yield { type: "usage", usageRecord: { usage: { totalTokens: 5 } } }
    yield { type: "finish-step", usage: { totalTokens: 150 } }
    yield { type: "text-delta", text: "answer" }
    yield { type: "finish" }
  }
  const agent = defineAgent({ capabilities: [quotas(limits)], driver: { run: () => ({ fullStream: chunks() }) } })
  const stream = await streamAgentInline(agent, runtime, input)
  if (!isAsyncIterable(stream)) throw new Error("Expected an Agent stream")
  for await (const _chunk of stream) break
  expect(await counts()).toEqual([0, 155])
})

it("keeps reported steps when an eager extension sees a bare finish", async () => {
  async function* chunks() {
    yield { type: "finish-step", usage: { totalTokens: 150 } }
    yield { type: "finish-step", usage: { totalTokens: 5 } }
    yield { type: "finish" }
  }
  const run = () => ({ fullStream: chunks(), usage: { totalTokens: 5 } })
  const agent = defineAgent({ capabilities: [quotas(limits), usage({ pricing: false })], driver: { run } })
  const result = await runAgentWithContext(agent, runtime, input)
  if (!result || typeof result !== "object" || !("fullStream" in result) || !isAsyncIterable(result.fullStream)) throw new Error("Expected fullStream")
  const events: unknown[] = []
  for await (const event of result.fullStream) events.push(event)
  expect(events).toContainEqual(expect.objectContaining({ type: "finish" }))
  expect(await counts()).toEqual([1, 155])
})
