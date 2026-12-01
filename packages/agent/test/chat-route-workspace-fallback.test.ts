import { effectScope } from "vue"
import { jsonSchema, tool } from "ai"
import { MockLanguageModelV3 } from "ai/test"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { defineChatCapability } from "../src/chat-trigger.ts"
import { defineAgent, defineCapability, runAgent } from "../src/index.ts"
import { createChannelChatRouteHandler } from "../src/server/internal.ts"
import { useAgent, useChat } from "../src/vue.ts"

import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"

const usage = { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } }

afterEach(() => vi.unstubAllGlobals())

function streamOf(parts: LanguageModelV3StreamPart[]): ReadableStream<LanguageModelV3StreamPart> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  })
}

function toolLoopModel(toolNames: (step: number) => string = () => "lookup", secondStepFinish: "stop" | "tool-calls" = "tool-calls") {
  let streamCalls = 0
  let toolLoopCalls = 0
  return new MockLanguageModelV3({
    doGenerate: async ({ tools }) => {
      if (!tools?.length) {
        const text = secondStepFinish === "stop" ? '{"answer":"Fallback answer"}' : "Fallback answer"
        return { content: [{ text, type: "text" }], finishReason: { raw: "stop", unified: "stop" }, usage, warnings: [] }
      }
      toolLoopCalls += 1
      const finish = toolLoopCalls === 2 ? secondStepFinish : "tool-calls"
      return {
        content: [{ input: "{}", toolCallId: `call-${toolLoopCalls}`, toolName: toolNames(toolLoopCalls), type: "tool-call" }],
        finishReason: { raw: finish, unified: finish },
        usage,
        warnings: [],
      }
    },
    doStream: async () => {
      streamCalls += 1
      return {
        stream: streamOf([
          { type: "stream-start", warnings: [] },
          { input: "{}", toolCallId: `call-${streamCalls}`, toolName: toolNames(streamCalls), type: "tool-call" },
          { finishReason: { raw: "tool_calls", unified: "tool-calls" }, type: "finish", usage },
        ]),
      }
    },
  })
}

function lookupCapability() {
  return defineCapability({
    id: "lookup",
    tools: () => ({
      lookup: tool({
        description: "Looks up the answer.",
        execute: async () => ({ found: "client.py:7" }),
        inputSchema: jsonSchema<Record<string, never>>({ properties: {}, type: "object" }),
      }),
      publish: tool({
        description: "Publishes the answer.",
        execute: async () => ({ published: true }),
        inputSchema: jsonSchema<Record<string, never>>({ properties: {}, type: "object" }),
        needsApproval: true,
      }),
    }),
  })
}

function serveHandler(handler: ReturnType<typeof createChannelChatRouteHandler>) {
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), "https://example.com")
    // SAFETY: agentName is the only route option this test needs.
    return await handler(new Request(url, init), { agentName: "support" } as never)
  })
}

describe("Agent chat route workspace fallback", () => {
  it.each([undefined, "approved", "denied"] as const)("streams the fallback at the step limit with automatic decision %s", async (decision) => {
    const model = toolLoopModel(step => step === 1 || !decision ? "lookup" : "publish")
    serveHandler(createChannelChatRouteHandler(
      // SAFETY: The minimal Agent definition exercises only the route's UI message stream.
      defineAgent({
        capabilities: [defineChatCapability(), lookupCapability()],
        driver: { execution: { ...(decision ? { callSettings: { toolApproval: { publish: decision } } } : {}), stepLimit: 2 }, model },
      }) as never,
    ))
    const scope = effectScope()
    const chat = scope.run(() => useChat(useAgent("support"), { api: "/chat", id: "chat-1" }))!

    await chat.sendMessage({ text: "Where is Posthog initialized?" })

    expect(chat.error.value).toBeUndefined()
    expect(chat.status.value).toBe("ready")
    expect(chat.messages.value.at(-1)?.parts).toContainEqual(expect.objectContaining({ text: "Fallback answer", type: "text" }))
    expect(model.doGenerateCalls).toHaveLength(1)
    scope.stop()
  })

  it("does not write a fallback answer while a tool waits for approval", async () => {
    const model = toolLoopModel(step => step === 1 ? "lookup" : "publish")
    serveHandler(createChannelChatRouteHandler(
      // SAFETY: The minimal Agent definition exercises only the route's UI message stream.
      defineAgent({
        capabilities: [defineChatCapability(), lookupCapability()],
        driver: { execution: { stepLimit: 3 }, model },
      }) as never,
    ))
    const scope = effectScope()
    const chat = scope.run(() => useChat(useAgent("support"), { api: "/chat", id: "chat-1" }))!

    await chat.sendMessage({ text: "Where is Posthog initialized?" })

    expect(chat.error.value).toBeUndefined()
    expect(chat.messages.value.at(-1)?.parts).toContainEqual(expect.objectContaining({ state: "approval-requested", type: "tool-publish" }))
    expect(chat.messages.value.at(-1)?.parts).not.toContainEqual(expect.objectContaining({ text: "Fallback answer" }))
    expect(model.doGenerateCalls).toHaveLength(0)
    scope.stop()
  })
})

describe("Agent generate workspace fallback", () => {
  it.each(["approved", "denied"] as const)("returns the fallback after an automatic %s decision", async (decision) => {
    const model = toolLoopModel(step => step === 1 ? "lookup" : "publish")
    const agent = defineAgent({
      capabilities: [lookupCapability()],
      driver: { execution: { callSettings: { toolApproval: { publish: decision } }, stepLimit: 2 }, model },
      runtime: false,
    })

    const [error, result] = await runAgent(agent, { prompt: "Where is Posthog initialized?" })

    expect(error).toBeUndefined()
    expect(result?.text).toBe("Fallback answer")
    expect(model.doGenerateCalls).toHaveLength(3)
  })

  it("does not synthesize or repair invalid native output while approval is pending", async () => {
    const model = toolLoopModel(step => step === 1 ? "lookup" : "publish", "stop")
    const agent = defineAgent({
      capabilities: [lookupCapability()],
      driver: { execution: { stepLimit: 2 }, model, output: { maxAttempts: 2, schema: z.object({ answer: z.string() }) } },
      runtime: false,
    })

    const [error, result] = await runAgent(agent, { prompt: "Where is Posthog initialized?" })

    expect(error).toMatchObject({ cause: { code: "AGENT_OUTPUT_INVALID_JSON" }, code: "AGENT_RUN_FAILED" })
    expect(result).toBeUndefined()
    expect(model.doGenerateCalls).toHaveLength(2)
  })
})
