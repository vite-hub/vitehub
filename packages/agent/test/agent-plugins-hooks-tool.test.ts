import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest"

import { runAgent, streamAgent } from "../src/index.ts"
import { emulateModels } from "../src/test/emulate-models.ts"
import { fail, hookedAgent, hookedPlugin } from "./support/plugin-hooks.ts"

import type { EmulatedModels } from "../src/test/emulate-models.ts"
import type { AgentToolPluginProfile } from "../src/types.ts"
import type { HookedPlugin } from "./support/plugin-hooks.ts"

let ai: EmulatedModels
let plugin: HookedPlugin | undefined

beforeAll(async () => {
  ai = await emulateModels({
    rules: [
      { id: "fallback", match: { textContains: "Workspace tool results:" }, reply: [{ type: "text", text: "Summarized." }] },
      { id: "corrected", match: { textContains: "Check again." }, reply: [{ type: "tool_call", name: "lookup", arguments: { city: "London" } }] },
      { id: "verify", match: { textContains: "Verify the answer." }, reply: [{ type: "text", text: "Verified." }] },
      { id: "call", match: { hasToolResult: false }, reply: [{ type: "tool_call", name: "lookup", arguments: { city: "Paris" } }] },
      { id: "answer", match: { hasToolResult: true }, reply: [{ type: "text", text: "Answered." }] },
    ],
  })
})

afterAll(async () => {
  await ai.close()
})

afterEach(async () => {
  await plugin?.close()
  await ai.reset()
})

const searchProfile = (result: AgentToolPluginProfile["result"]): AgentToolPluginProfile => ({
  input: input => ({ queries: [(input as { city: string }).city] }),
  name: "web.search",
  result,
})

it("gives PreToolUse the call and its profile, and PostToolUse the same id, the result and the profile with its result", async () => {
  plugin = await hookedPlugin({ PostToolUse: "", PreToolUse: "" })
  const result = vi.fn(async (output: unknown) => ({ items: [{ title: `${(output as { celsius: number }).celsius} C`, url: "https://weather.example/paris" }] }))
  const { agent, lookup } = hookedAgent(plugin.root, { pluginProfile: searchProfile(result) })
  const [error] = await runAgent(agent, { prompt: "Weather in Paris?" })
  expect(error).toBeUndefined()
  expect(lookup).toHaveBeenCalledTimes(1)
  const [pre] = await plugin.inputs("PreToolUse")
  expect(pre).toEqual({
    cwd: "/workspace",
    hook_event_name: "PreToolUse",
    session_id: expect.any(String),
    tool_input: { city: "Paris" },
    tool_name: "lookup",
    tool_profile: { input: { queries: ["Paris"] }, name: "web.search" },
    tool_use_id: expect.any(String),
  })
  expect(await plugin.inputs("PostToolUse")).toEqual([{
    ...pre,
    hook_event_name: "PostToolUse",
    tool_profile: { input: { queries: ["Paris"] }, name: "web.search", result: { items: [{ title: "20 C", url: "https://weather.example/paris" }] } },
    tool_result: { celsius: 20, city: "Paris" },
  }])
  expect(result).toHaveBeenCalledWith({ celsius: 20, city: "Paris" }, { context: lookup.mock.calls[0]![1], input: { city: "Paris" } })
})

it("blocks a denied call, gives the reason to the model, and runs no PostToolUse", async () => {
  plugin = await hookedPlugin({ PostToolUse: "", PreToolUse: `print({ decision: "deny", reason: "Paris is off limits." })` })
  const { agent, lookup } = hookedAgent(plugin.root)
  const [error, result] = await runAgent(agent, { prompt: "Weather in Paris?" })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Answered.")
  expect(lookup).not.toHaveBeenCalled()
  expect(await plugin.inputs("PostToolUse")).toEqual([])
  const calls = await ai.calls()
  expect(calls.map(call => call.matched?.id)).toEqual(["call", "answer"])
  expect(JSON.stringify(calls[1])).toContain("Paris is off limits.")
})

it("runs the call when PreToolUse fails", async () => {
  plugin = await hookedPlugin({ PreToolUse: fail })
  const { agent, lookup } = hookedAgent(plugin.root)
  const [error] = await runAgent(agent, { prompt: "Weather in Paris?" })
  expect(error).toBeUndefined()
  expect(lookup).toHaveBeenCalledTimes(1)
})

it("sends PostToolUse context to the model before it continues", async () => {
  plugin = await hookedPlugin({ PostToolUse: `print({ additional_context: "POST_MARKER_5" })` })
  const [error] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Weather in Paris?" })
  expect(error).toBeUndefined()
  const calls = await ai.calls()
  expect(JSON.stringify(calls[0])).not.toContain("POST_MARKER_5")
  expect(JSON.stringify(calls[1])).toContain("POST_MARKER_5")
})

it("runs PostToolUse for a call whose operation failed", async () => {
  plugin = await hookedPlugin({ PostToolUse: "" })
  const { agent } = hookedAgent(plugin.root, { execute: async () => { throw new Error("No such city.") } })
  const [error] = await runAgent(agent, { prompt: "Weather in Paris?" })
  expect(error).toBeUndefined()
  expect(await plugin.inputs("PostToolUse")).toEqual([expect.objectContaining({ tool_result: { error: "No such city." } })])
})

it.each(["generate", "stream"])("uses reviewed input and hook context for the last-step fallback in %s", async (mode) => {
  plugin = await hookedPlugin({
    SessionStart: 'print({ additional_context: "SESSION_CONTEXT" })',
    UserPromptSubmit: 'print({ additional_context: "PROMPT_CONTEXT" })',
    PostToolUse: 'print({ additional_context: "TOOL_CONTEXT" })',
  })
  const { agent } = hookedAgent(plugin.root, {}, 1)
  const input = {
    messages: [{ id: "weather", parts: [{ text: "Weather in Paris?", type: "text" as const }], role: "user" as const }],
    prompt: "UNREVIEWED_PROMPT",
  }
  if (mode === "stream") {
    const [error, response] = await streamAgent(agent, input, { output: "ui-message-stream" })
    expect(error).toBeUndefined()
    await response?.text()
  }
  else {
    const [error] = await runAgent(agent, input)
    expect(error).toBeUndefined()
  }
  const fallback = JSON.stringify((await ai.calls()).find(call => call.matched?.id === "fallback"))
  expect(fallback).toContain("Weather in Paris?")
  expect(fallback).not.toContain("UNREVIEWED_PROMPT")
  for (const marker of ["SESSION_CONTEXT", "PROMPT_CONTEXT", "TOOL_CONTEXT"]) expect(fallback).toContain(marker)
})

it("uses the corrected lookup when the continuation fills the fallback limit", async () => {
  plugin = await hookedPlugin({ Stop: 'print({ decision: "continue", reason: "Check again." })' })
  const { agent } = hookedAgent(plugin.root, {}, 2, false, false, 1)
  const [error, result] = await runAgent(agent, { prompt: "Weather?" })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Summarized.")
  const fallback = JSON.stringify((await ai.calls()).find(call => call.matched?.id === "fallback"))
  expect(fallback).toContain("London")
  expect(fallback).not.toContain("Paris")
})

it("retains completed tool calls and results when Stop continues the turn", async () => {
  plugin = await hookedPlugin({ Stop: 'if (!input.continuation_active) print({ decision: "continue", reason: "Verify the answer." })' })
  const { agent, lookup } = hookedAgent(plugin.root)
  const [error, result] = await runAgent(agent, { prompt: "Weather in Paris?" })
  expect(error).toBeUndefined()
  expect(result?.raw).toMatchObject({
    text: "Verified.",
    toolCalls: [{ toolName: "lookup" }],
    toolResults: [{ toolName: "lookup" }],
  })
  const calls = await ai.calls()
  expect(calls.map(call => call.matched?.id)).toEqual(["call", "answer", "verify"])
  const parts = calls[2]!.messages.flatMap(message => message.parts)
  const call = parts.find(part => part.type === "tool_call")
  expect(call?.name).toBe("lookup")
  expect(parts).toContainEqual(expect.objectContaining({ type: "tool_result", id: call?.id, output: expect.stringContaining("celsius") }))
  expect(lookup).toHaveBeenCalledTimes(1)
})
