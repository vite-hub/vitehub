import { jsonSchema, tool } from "ai"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { withNamedToolChoice } from "../src/internal/agent-emulation.ts"
import { startAiEmulator } from "../src/internal/ai-emulator.ts"
import { defineAgent, defineCapability, runAgent } from "../src/index.ts"
import { emulateModels } from "../src/test/emulate-models.ts"

import type { AiEmulator } from "../src/internal/ai-emulator.ts"

let emulator: AiEmulator

beforeAll(async () => {
  emulator = await startAiEmulator({})
})

afterAll(async () => {
  await emulator.close()
})

beforeEach(() => {
  vi.stubEnv("AI_GATEWAY_API_KEY", undefined)
  vi.stubEnv("VERCEL_OIDC_TOKEN", undefined)
  vi.stubEnv("VITEHUB_MODELS", undefined)
  vi.stubEnv("VITEHUB_DEV_MODEL_FALLBACK_URL", emulator.url)
  vi.stubEnv("NODE_ENV", "development")
  return () => vi.unstubAllEnvs()
})

function statsAgent(model: string) {
  const feedbackStats = vi.fn(async ({ days }: { days: number }) => ({ days, open: 3 }))
  const feedbackSearch = vi.fn(async () => [])
  const agent = defineAgent({
    runtime: false,
    driver: { model },
    capabilities: [defineCapability({
      id: "feedback",
      tools: () => ({
        feedback: tool({
          description: "List feedback.",
          inputSchema: jsonSchema<Record<string, never>>({ type: "object", properties: {}, additionalProperties: false }),
          execute: feedbackSearch,
        }),
        feedback_stats: tool({
          description: "Count open feedback.",
          inputSchema: jsonSchema<{ days: number }>({ type: "object", properties: { days: { type: "integer" } }, required: ["days"], additionalProperties: false }),
          execute: feedbackStats,
        }),
      }),
    })],
  })
  return { agent, feedbackSearch, feedbackStats }
}

it.each(["openai/gpt-5.1", "anthropic/claude-sonnet-4.6", "google/gemini-3-pro"])("calls the tool that the prompt names on the dev fallback emulator with %s", async (model) => {
  const { agent, feedbackSearch, feedbackStats } = statsAgent(model)

  const [error, result] = await runAgent(agent, { prompt: "How many reports are open? Use feedback_stats." })

  expect(error).toBeUndefined()
  expect(feedbackStats).toHaveBeenCalledTimes(1)
  expect(feedbackStats).toHaveBeenCalledWith({ days: expect.any(Number) }, expect.anything())
  expect(feedbackSearch).not.toHaveBeenCalled()
  expect(result?.text).toBe("Received the result of feedback_stats.")
})

it("calls no tool when the prompt names none", async () => {
  const { agent, feedbackSearch, feedbackStats } = statsAgent("openai/gpt-5.1")

  const [error, result] = await runAgent(agent, { prompt: "How many feedback_statistics are open?" })

  expect(error).toBeUndefined()
  expect(feedbackStats).not.toHaveBeenCalled()
  expect(feedbackSearch).not.toHaveBeenCalled()
  expect(result?.text).toBe("How many feedback_statistics are open?")
})

it("calls the tool that the prompt names first", async () => {
  const { agent, feedbackSearch, feedbackStats } = statsAgent("openai/gpt-5.1")

  const [error] = await runAgent(agent, { prompt: "Call feedback, then feedback_stats." })

  expect(error).toBeUndefined()
  expect(feedbackSearch).toHaveBeenCalledTimes(1)
  expect(feedbackStats).not.toHaveBeenCalled()
})

it("lets a matching rule answer before the named tool", async () => {
  await using ai = await emulateModels({ rules: [{ id: "text", match: { textContains: "feedback_stats" }, reply: [{ type: "text", text: "From the rule." }] }] })
  const { agent, feedbackStats } = statsAgent("openai/gpt-5.1")

  const [error, result] = await runAgent(agent, { prompt: "Use feedback_stats." })

  expect(error).toBeUndefined()
  expect(result?.text).toBe("From the rule.")
  expect(feedbackStats).not.toHaveBeenCalled()
  expect((await ai.calls()).map(call => call.matched?.id)).toEqual(["text"])
})

it("keeps a tool choice that the call sets and acts only on a user message", () => {
  const tools = [{ type: "function" as const, name: "feedback_stats", inputSchema: { type: "object" as const } }]
  const user = { role: "user" as const, content: [{ type: "text" as const, text: "Use feedback_stats." }] }

  expect(withNamedToolChoice({ prompt: [user], tools, toolChoice: { type: "none" } }).toolChoice).toEqual({ type: "none" })
  expect(withNamedToolChoice({ prompt: [user], tools, toolChoice: { type: "auto" } }).toolChoice).toEqual({ type: "tool", toolName: "feedback_stats" })
  expect(withNamedToolChoice({ prompt: [user, { role: "assistant", content: [{ type: "text", text: "Done." }] }], tools }).toolChoice).toBeUndefined()
})

it("calls the named tool under emulateModels() without strict mode", async () => {
  await using ai = await emulateModels({ strict: false })
  const { agent, feedbackStats } = statsAgent("openai/gpt-5.1")

  const [error] = await runAgent(agent, { prompt: "Use feedback_stats." })

  expect(error).toBeUndefined()
  expect(feedbackStats).toHaveBeenCalledTimes(1)
  expect((await ai.calls()).map(call => call.matched)).toEqual([{ default: "forced_tool" }, { default: "tool_result" }])
})
