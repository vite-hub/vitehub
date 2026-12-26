import * as v from "valibot"
import { describe, expect, it, vi } from "vitest"

import { createTraceEventLog } from "@vite-hub/runtime"

import { defineAgent, defineCapability } from "../src/index.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"
import { channelMessageData } from "../src/invocation/channel-delivery.ts"
import { channelMessageContextKey } from "../src/internal/channel-delivery-handlers.ts"
import { createChannelWebhookRouteHandler } from "../src/server/internal.ts"
import {
  type AgentTraceContext,
  traceAgentChannelDeliveryEffect,
  traceAgentInvocationFinish,
  traceAgentInvocationStart,
  traceAgentStreamEvent,
} from "../src/trace.ts"

describe("Agent hot-path optimizations", () => {
  it("memoizes channelMessageData per invocation context and invalidates when stored value or schema changes", async () => {
    const base = v.object({ id: v.string(), subject: v.string() })
    const validate = vi.fn((value: unknown) => base["~standard"].validate(value))
    const schema = {
      "~standard": {
        validate,
        vendor: "valibot",
        version: 1 as const,
      },
    }
    const channel = {
      kind: "gmail",
      message: { data: schema as never },
    } as never

    const context = createAgentInvocationContextStore({
      [channelMessageContextKey]: { id: "m-1", subject: "Hello" },
    })

    const first = await channelMessageData(channel, "gmail", context, true)
    const second = await channelMessageData(channel, "gmail", context, true)
    const third = await channelMessageData(channel, "gmail", context, false)

    expect(first).toEqual({ id: "m-1", subject: "Hello" })
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(validate).toHaveBeenCalledTimes(1)

    context.set(channelMessageContextKey, { id: "m-2", subject: "Updated" }, { overwrite: true })
    const fourth = await channelMessageData(channel, "gmail", context, true)
    expect(fourth).toEqual({ id: "m-2", subject: "Updated" })
    expect(validate).toHaveBeenCalledTimes(2)

    const emptyContext = createAgentInvocationContextStore()
    await expect(channelMessageData(channel, "gmail", emptyContext, false)).resolves.toBeUndefined()
    await expect(channelMessageData(channel, "gmail", emptyContext, true)).rejects.toThrow()
  })

  it("skips trace attribute work when traceLog is absent and redacts usage.calls once when tracing", async () => {
    const messagesGetter = vi.fn(() => [{ id: "m1", parts: [{ text: "hi", type: "text" as const }], role: "user" as const }])
    const input: Record<string, unknown> = {}
    Object.defineProperty(input, "messages", { configurable: true, enumerable: true, get: messagesGetter })

    const noTraceContext = {
      context: createAgentInvocationContextStore(),
      input,
      invoker: { id: "user-1", kind: "user" as const },
      run: { messageId: "m1", runId: "run-1" },
      runtime: { capabilities: {}, memo: <T>(_key: string, create: () => T) => create(), runtime: "node", runtimeConfig: {}, waitUntil: () => {} },
    } as unknown as AgentTraceContext

    await traceAgentInvocationStart(noTraceContext, input as never, false, false)
    await traceAgentChannelDeliveryEffect(noTraceContext, { kind: "reply", payload: "hello" })
    await traceAgentStreamEvent(noTraceContext, { id: "1", text: "chunk", type: "text-delta" })
    await traceAgentInvocationFinish(noTraceContext, { "usage.record": { calls: [{ model: "m" }], model: "m" } })
    expect(messagesGetter).not.toHaveBeenCalled()

    const traceLog = createTraceEventLog({ content: "content" })
    const callReadSpy = vi.fn(() => "Bearer secret-provider")
    const callRecord: Record<string, unknown> = { model: "gpt-test" }
    Object.defineProperty(callRecord, "provider", { enumerable: true, get: callReadSpy })

    const tracedContext = {
      ...noTraceContext,
      input: { prompt: "hi" },
      runtime: { ...noTraceContext.runtime, traceLog },
    } as unknown as AgentTraceContext

    await traceAgentInvocationFinish(tracedContext, {
      "usage.record": { calls: [callRecord], model: "gpt-test", provider: "openai" },
    })
    const finishEntry = traceLog.entries().find(entry => entry.name === "agent.invocation.finish")
    expect(finishEntry?.attributes?.["usage.record"]).toMatchObject({
      calls: [{ model: "gpt-test", provider: "Bearer [REDACTED]" }],
      model: "gpt-test",
    })
  })

  it("parses non-Chat webhook payloads once and skips payload fingerprinting SHA-256", async () => {
    const receivedInputs: unknown[] = []
    const agent = defineAgent({
      capabilities: [
        defineCapability({
          id: "other",
          triggers: {
            ping: {
              invoke: () => Response.json({ ok: true }),
              webhooks: [{ id: "ping", path: "/webhooks/ping", provider: "custom", secret: false }],
            },
          },
        }),
      ],
      channels: {
        gmail: {
          kind: "gmail",
          triggers: {
            webhook: {
              invoke: (_context, input) => {
                receivedInputs.push(input)
                return Response.json({ accepted: true, ok: true })
              },
              webhooks: [{ id: "gmail", path: "/_vitehub/agents/mail/webhooks/gmail", provider: "gmail", secret: false }],
            },
          },
        },
      },
      driver: { run: async () => "ok" },
      name: "mail",
    })
    const handler = createChannelWebhookRouteHandler(agent as never)
    const body = JSON.stringify({ historyId: "99", message: { messageId: "msg-1" } })

    const jsonParseSpy = vi.spyOn(JSON, "parse")
    const digestSpy = vi.spyOn(crypto.subtle, "digest")
    try {
      const response = await handler(
        new Request("https://example.com/_vitehub/agents/mail/webhooks/gmail", {
          body,
          headers: { "content-type": "application/json" },
          method: "POST",
        }),
        "gmail",
        { agentName: "mail" },
      )
      expect(response.status).toBe(200)
      expect(receivedInputs).toHaveLength(1)
      expect((receivedInputs[0] as { payload?: unknown }).payload).toEqual({ historyId: "99", message: { messageId: "msg-1" } })
      const bodyParses = jsonParseSpy.mock.calls.filter(([text]) => text === body)
      expect(bodyParses).toHaveLength(1)
      expect(digestSpy).not.toHaveBeenCalled()
    }
    finally {
      jsonParseSpy.mockRestore()
      digestSpy.mockRestore()
    }
  })
})
