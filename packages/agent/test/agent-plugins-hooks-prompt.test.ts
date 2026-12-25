import { afterAll, afterEach, beforeAll, expect, it } from "vitest"

import { runAgent } from "../src/index.ts"
import { emulateModels } from "../src/test/emulate-models.ts"
import { fail, hookedAgent, hookedPlugin } from "./support/plugin-hooks.ts"

import type { EmulatedModels } from "../src/test/emulate-models.ts"
import type { HookedPlugin } from "./support/plugin-hooks.ts"

let ai: EmulatedModels
let plugin: HookedPlugin | undefined

beforeAll(async () => {
  ai = await emulateModels({ rules: [{ id: "answer", match: {}, reply: [{ type: "text", text: "Done." }] }] })
})

afterAll(async () => {
  await ai.close()
})

afterEach(async () => {
  await plugin?.close()
  await ai.reset()
})

it("gives UserPromptSubmit the prompt and sends its context before the model processes the prompt", async () => {
  plugin = await hookedPlugin({ UserPromptSubmit: `print({ additional_context: "PROMPT_MARKER_3" })` })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Plan my trip." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(await plugin.inputs("UserPromptSubmit")).toEqual([{ cwd: "/workspace", hook_event_name: "UserPromptSubmit", prompt: "Plan my trip.", session_id: expect.any(String) }])
  const calls = await ai.calls()
  expect(calls).toHaveLength(1)
  expect(JSON.stringify(calls[0])).toContain("PROMPT_MARKER_3")
})

it("prevents a denied request, gives the reason to the submitter, and delivers no context", async () => {
  plugin = await hookedPlugin({
    SessionStart: `print({ additional_context: "SESSION_MARKER_7" })`,
    UserPromptSubmit: `print({ decision: "deny", reason: "No trips on Sunday." })`,
  })
  const [error] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Plan my trip." })
  expect(error?.cause).toMatchObject({ code: "AGENT_PLUGIN_PROMPT_DENIED", message: expect.stringContaining("No trips on Sunday.") })
  expect(await ai.calls()).toEqual([])
})

it("processes the request when UserPromptSubmit fails", async () => {
  plugin = await hookedPlugin({ UserPromptSubmit: fail })
  const { agent, reports } = hookedAgent(plugin.root)
  const [error, result] = await runAgent(agent, { prompt: "Plan my trip." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(reports()).toContainEqual(expect.objectContaining({ code: "hooks.invocation-failed", plugin: "guard" }))
})

it("reviews model-visible data in messages even with a separate prompt", async () => {
  plugin = await hookedPlugin({ UserPromptSubmit: 'if (input.prompt.includes("Sunday")) print({ decision: "deny", reason: "No trips on Sunday." })' })
  const [error] = await runAgent(hookedAgent(plugin.root).agent, {
    messages: [
      { id: "trip", parts: [{ data: { day: "Sunday" }, type: "data" }], role: "user" },
      { id: "follow-up", parts: [{ text: "Which train?", type: "text" }], role: "user" },
    ],
    prompt: "Plan my trip.",
  })
  expect(error?.cause).toMatchObject({ code: "AGENT_PLUGIN_PROMPT_DENIED" })
  expect(await ai.calls()).toEqual([])
})

it("reviews a request before an assistant prefill", async () => {
  plugin = await hookedPlugin({ UserPromptSubmit: 'if (input.prompt.includes("Sunday")) print({ decision: "deny", reason: "No trips on Sunday." })' })
  const [error] = await runAgent(hookedAgent(plugin.root).agent, {
    messages: [
      { id: "request", parts: [{ text: "Travel on Sunday", type: "text" }], role: "user" },
      { id: "prefill", parts: [{ text: "The next train", type: "text" }], role: "assistant" },
    ],
  })
  expect(error?.cause).toMatchObject({ code: "AGENT_PLUGIN_PROMPT_DENIED" })
  expect(await ai.calls()).toEqual([])
})
