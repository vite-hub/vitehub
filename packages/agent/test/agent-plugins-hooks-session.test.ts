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

it("runs SessionStart once before the first model request, with the common fields, and sends its context", async () => {
  plugin = await hookedPlugin({ SessionStart: `print({ additional_context: "SESSION_MARKER_7" })` })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Hello there." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  const inputs = await plugin.inputs("SessionStart")
  expect(inputs).toEqual([{ cwd: "/workspace", hook_event_name: "SessionStart", session_id: expect.any(String) }])
  const calls = await ai.calls()
  expect(calls).toHaveLength(1)
  expect(JSON.stringify(calls[0])).toContain("SESSION_MARKER_7")
})

it("does not block the turn when SessionStart fails", async () => {
  plugin = await hookedPlugin({ SessionStart: fail })
  const [error, result] = await runAgent(hookedAgent(plugin.root).agent, { prompt: "Hello there." })
  expect(error).toBeUndefined()
  expect(result?.text).toBe("Done.")
  expect(await plugin.inputs("SessionStart")).toHaveLength(1)
})

it("does not run SessionStart for a session that has a model answer already", async () => {
  plugin = await hookedPlugin({ SessionStart: `print({ additional_context: "SESSION_MARKER_7" })` })
  const [error] = await runAgent(hookedAgent(plugin.root).agent, {
    messages: [
      { id: "m1", parts: [{ text: "Hello there.", type: "text" }], role: "user" },
      { id: "m2", parts: [{ text: "Hi.", type: "text" }], role: "assistant" },
      { id: "m3", parts: [{ text: "Again.", type: "text" }], role: "user" },
    ],
  })
  expect(error).toBeUndefined()
  expect(await plugin.inputs("SessionStart")).toEqual([])
  expect(JSON.stringify(await ai.calls())).not.toContain("SESSION_MARKER_7")
})
