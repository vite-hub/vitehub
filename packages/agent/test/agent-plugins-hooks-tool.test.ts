import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest"

import { runAgent } from "../src/index.ts"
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
